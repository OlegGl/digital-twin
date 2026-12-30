/**
 * Turns detected alerts + the stored operator history into the API response:
 * workflow state, ordering, summary counts and live status maps. Pure.
 */
import type { BuildingConfig } from '@/lib/buildingSchema';
import { SEVERITY_RANK } from './rules';
import type { Alert, AlertAction, AlertsResponse, AlertSummary, AlertWorkflow, Severity } from './types';

/** An operator action as stored, with what is needed to list the alert later. */
export interface StoredAction extends AlertAction {
  /** '' for alerts from real telemetry, else the id of the scenario run that raised the alert (see scope.ts). */
  scope: string;
  /** The alert came from a synthetic fault scenario (scope !== ''). */
  simulated: boolean;
}

/** Workflow follows from the action history: acknowledge → acknowledged, resolve → resolved, reopen → new. */
export function deriveWorkflow(actions: Pick<AlertAction, 'action'>[]): AlertWorkflow {
  let workflow: AlertWorkflow = 'new';
  for (const a of actions) {
    if (a.action === 'acknowledge') workflow = 'acknowledged';
    else if (a.action === 'resolve') workflow = 'resolved';
    else if (a.action === 'reopen') workflow = 'new';
  }
  return workflow;
}

function publicAction(a: StoredAction | AlertAction): AlertAction {
  return {
    id: a.id,
    alertId: a.alertId,
    action: a.action,
    actor: a.actor,
    ...(a.note ? { note: a.note } : {}),
    createdAt: a.createdAt,
  };
}

/** Attach the operator history to an alert and derive its workflow. */
export function withActions(alert: Alert, actions: Array<StoredAction | AlertAction>): Alert {
  const ordered = [...actions].sort((a, b) => a.createdAt.localeCompare(b.createdAt)).map(publicAction);
  return { ...alert, actions: ordered, workflow: deriveWorkflow(ordered) };
}

export function groupActions(actions: StoredAction[]): Map<string, StoredAction[]> {
  const byAlert = new Map<string, StoredAction[]>();
  for (const a of actions) {
    const list = byAlert.get(a.alertId);
    if (list) list.push(a);
    else byAlert.set(a.alertId, [a]);
  }
  return byAlert;
}

/**
 * Alerts that have operator history but are no longer detected (their episode
 * left the evaluation window, or the simulation that produced them was reset).
 *  - resolved → always kept, as history;
 *  - still open and from real telemetry → kept (an alarm stays open until an
 *    operator resolves it);
 *  - still open and simulated → dropped: the simulated world it belonged to is gone.
 */
export function historicalAlertIds(detected: Alert[], actions: StoredAction[], limit = 50): string[] {
  const live = new Set(detected.map((a) => a.id));
  const candidates: Array<{ id: string; last: string }> = [];
  for (const [alertId, list] of groupActions(actions)) {
    if (live.has(alertId)) continue;
    const resolved = deriveWorkflow(list) === 'resolved';
    const simulated = list.some((a) => a.simulated);
    if (!resolved && simulated) continue;
    candidates.push({ id: alertId, last: list.reduce((m, a) => (a.createdAt > m ? a.createdAt : m), '') });
  }
  return candidates.sort((a, b) => b.last.localeCompare(a.last)).slice(0, limit).map((c) => c.id);
}

function lastResolveTime(alert: Alert): string {
  for (let i = alert.actions.length - 1; i >= 0; i--) {
    if (alert.actions[i].action === 'resolve') return alert.actions[i].createdAt;
  }
  return alert.startedAt;
}

/** Open first (critical → warning → info, newest first), then resolved (most recently resolved first). */
export function sortAlerts(alerts: Alert[]): Alert[] {
  const open = alerts.filter((a) => a.workflow !== 'resolved').sort(
    (a, b) => SEVERITY_RANK[b.severity] - SEVERITY_RANK[a.severity] || b.startedAt.localeCompare(a.startedAt) || a.id.localeCompare(b.id),
  );
  const resolved = alerts.filter((a) => a.workflow === 'resolved').sort(
    (a, b) => lastResolveTime(b).localeCompare(lastResolveTime(a)) || a.id.localeCompare(b.id),
  );
  return [...open, ...resolved];
}

/**
 * @param detected   alerts from the engine for the current window
 * @param actions    every stored action of the building
 * @param snapshots  stored copies of alerts that are no longer detected (see `historicalAlertIds`)
 */
export function assembleAlerts(
  building: BuildingConfig,
  detected: Alert[],
  actions: StoredAction[],
  snapshots: Alert[],
  now: number,
): AlertsResponse {
  const byAlert = groupActions(actions);
  const live = new Set(detected.map((a) => a.id));

  const alerts: Alert[] = detected.map((a) => withActions(a, byAlert.get(a.id) ?? []));
  for (const snapshot of snapshots) {
    if (live.has(snapshot.id)) continue;
    const history = byAlert.get(snapshot.id) ?? [];
    const merged = withActions(snapshot, history);
    // The fault is no longer in the telemetry we can see.
    if (merged.condition !== 'cleared') {
      merged.condition = 'cleared';
      merged.clearedAt = merged.clearedAt ?? history[history.length - 1]?.createdAt ?? merged.detectedAt;
    }
    alerts.push(merged);
  }

  const sorted = sortAlerts(alerts);
  const open = sorted.filter((a) => a.workflow !== 'resolved');

  let sensorsTotal = 0;
  for (const floor of building.floors) sensorsTotal += floor.sensors.length;
  const offline = new Set(detected.filter((a) => a.faultType === 'sensor-offline' && a.condition === 'active').map((a) => a.sensorId));

  const summary: AlertSummary = {
    critical: open.filter((a) => a.severity === 'critical').length,
    warning: open.filter((a) => a.severity === 'warning').length,
    info: open.filter((a) => a.severity === 'info').length,
    open: open.length,
    unacknowledged: open.filter((a) => a.workflow === 'new').length,
    sensorsTotal,
    sensorsOffline: offline.size,
  };

  // Live status: sensors whose fault is present in the telemetry right now.
  const sensorStatus: Record<string, 'warning' | 'alert'> = {};
  for (const a of detected) {
    if (a.condition !== 'active') continue;
    if (a.severity === 'critical') sensorStatus[a.sensorId] = 'alert';
    else if (!sensorStatus[a.sensorId]) sensorStatus[a.sensorId] = 'warning';
  }

  const structureStatus: Record<string, Severity> = {};
  for (const a of open) {
    if (!a.structureId) continue;
    const current = structureStatus[a.structureId];
    if (!current || SEVERITY_RANK[a.severity] > SEVERITY_RANK[current]) structureStatus[a.structureId] = a.severity;
  }

  return {
    buildingId: building.id,
    generatedAt: new Date(now).toISOString(),
    alerts: sorted,
    summary,
    sensorStatus,
    structureStatus,
  };
}

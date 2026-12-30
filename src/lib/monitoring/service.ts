/**
 * Server-side entry points used by the API routes: evaluate a building,
 * list its alerts, record an operator action.
 */
import { getBuildingById } from '@/lib/dbQueries';
import type { BuildingConfig } from '@/lib/buildingSchema';
import { getAlertSnapshots, insertAlertAction, listAlertActions } from './actionsStore';
import { assembleAlerts, deriveWorkflow, groupActions, historicalAlertIds, withActions } from './assemble';
import { detectAlerts } from './engine';
import { gridFloor } from './series';
import { loadBuildingSeries } from './seriesProvider';
import { SHARED_SCOPE, alertScope, readableScopes, simulationFor } from './scope';
import type { Alert, AlertActionRequest, AlertsResponse, SimulationState } from './types';

export interface Detection {
  building: BuildingConfig;
  /** Alerts found in the telemetry, without operator history. */
  alerts: Alert[];
  /** Sensors evaluated on real readings. */
  realSensorIds: Set<string>;
  /** How long the evaluation took (ms) — 0 when served from cache. */
  evaluationMs: number;
}

// ─── Detection cache ─────────────────────────────────────────────────────────
// Detection is a pure function of (building, simulation, 5-minute bucket), and
// the alerts page polls every ~10 s, so the result is reused within a bucket.
// The key carries the whole simulation state (run ids, start and end times), so
// starting or stopping a scenario is seen at once. A short TTL keeps the live
// reading, real readings and building edits fresh. Operator actions are NOT
// cached: they are read from the database on every request.
const CACHE_TTL_MS = 15_000;
const CACHE_MAX = 64;
const cache = new Map<string, { at: number; value: Promise<Detection | null> }>();

async function evaluate(buildingId: string, simulation: SimulationState, now: number): Promise<Detection | null> {
  const building = await getBuildingById(buildingId);
  if (!building) return null;
  const started = performance.now();
  const series = await loadBuildingSeries(building, now, simulation);
  const alerts = detectAlerts(building, series);
  return { building, alerts, realSensorIds: series.realSensorIds, evaluationMs: performance.now() - started };
}

export function detect(buildingId: string, simulation: SimulationState, now: number): Promise<Detection | null> {
  const relevant = simulationFor(buildingId, simulation);
  const key = `${buildingId}|${JSON.stringify(relevant)}|${gridFloor(now)}`;
  const wall = Date.now();
  const hit = cache.get(key);
  if (hit && wall - hit.at < CACHE_TTL_MS) {
    return hit.value.then((d) => (d ? { ...d, evaluationMs: 0 } : d));
  }
  const value = evaluate(buildingId, relevant, now);
  cache.set(key, { at: wall, value });
  value.catch(() => cache.delete(key));
  if (cache.size > CACHE_MAX) {
    for (const [k, entry] of cache) {
      if (wall - entry.at >= CACHE_TTL_MS || cache.size > CACHE_MAX) cache.delete(k);
      if (cache.size <= CACHE_MAX / 2) break;
    }
  }
  return value;
}

/** Forget cached detections of a building (after an operator action). */
function invalidate(buildingId: string): void {
  for (const key of cache.keys()) {
    if (key.startsWith(`${buildingId}|`)) cache.delete(key);
  }
}

/** GET /api/alerts */
export async function getAlertsResponse(
  buildingId: string,
  simulation: SimulationState,
  now: number,
): Promise<{ response: AlertsResponse; evaluationMs: number } | null> {
  // Operator actions are always read fresh — only those in the requester's
  // scopes — and the read runs alongside detection.
  const scopes = readableScopes(buildingId, simulation);
  const [detection, actions] = await Promise.all([detect(buildingId, simulation, now), listAlertActions(buildingId, scopes)]);
  if (!detection) return null;
  const snapshots = await getAlertSnapshots(buildingId, historicalAlertIds(detection.alerts, actions), scopes);
  return {
    response: assembleAlerts(detection.building, detection.alerts, actions, snapshots, now),
    evaluationMs: detection.evaluationMs,
  };
}

export type ActionResult = { status: 'ok'; alert: Alert } | { status: 'building-not-found' } | { status: 'alert-not-found' };

/** POST /api/alerts/actions */
export async function applyAlertAction(
  request: AlertActionRequest,
  simulation: SimulationState,
  now: number,
): Promise<ActionResult> {
  const detection = await detect(request.buildingId, simulation, now);
  if (!detection) return { status: 'building-not-found' };

  const scopes = readableScopes(request.buildingId, simulation);
  const history = groupActions(await listAlertActions(request.buildingId, scopes)).get(request.alertId) ?? [];
  let alert = detection.alerts.find((a) => a.id === request.alertId);
  let scope: string;
  if (alert) {
    // Simulated alerts are stored under their scenario run; real ones are shared.
    scope = detection.realSensorIds.has(alert.sensorId) ? SHARED_SCOPE : alertScope(alert, simulation, now);
  } else {
    // Not in the current window: act on the stored copy, if the requester can see one.
    [alert] = await getAlertSnapshots(request.buildingId, [request.alertId], scopes);
    if (!alert) return { status: 'alert-not-found' };
    scope = history[history.length - 1]?.scope ?? SHARED_SCOPE;
    if (alert.condition !== 'cleared') {
      alert = { ...alert, condition: 'cleared', clearedAt: alert.clearedAt ?? history[history.length - 1]?.createdAt };
    }
  }

  // Actions that would not change anything are accepted without a new record.
  const workflow = deriveWorkflow(history);
  const noop =
    (request.action === 'acknowledge' && workflow !== 'new') ||
    (request.action === 'resolve' && workflow === 'resolved') ||
    (request.action === 'reopen' && workflow !== 'resolved');
  if (noop) return { status: 'ok', alert: withActions(alert, history) };

  const stored = await insertAlertAction({
    buildingId: request.buildingId,
    alertId: request.alertId,
    action: request.action,
    actor: request.actor,
    note: request.note,
    scope,
    snapshot: alert,
  });
  invalidate(request.buildingId);
  return { status: 'ok', alert: withActions(alert, [...history, stored]) };
}

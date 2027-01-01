/**
 * Brings the stored incidents of ONE requester's view in line with the alarms
 * listed right now. It is run once for the real alarms (scope '') and once for
 * the requester's simulated alarms: real and simulated alarms never share an
 * incident, but the simulated faults one visitor is running are grouped with
 * each other like real ones would be (each scenario run has its own alarm
 * scope; the incident takes the scope of the alarm that opened it). Pure: existing incidents + alarms + work orders in, the new state
 * and the list of changes out. The service applies the changes.
 *
 * - alarms whose fault is present are grouped (`grouping.ts`); a group joins
 *   the open incident that already holds one of its alarms (or the proactive
 *   incident on the same point), else reopens a resolved one (same alarm, or
 *   the same fault on the same point within a day), else opens a new incident;
 * - incidents are never merged and an alarm never moves between incidents;
 * - an alarm of a CLOSED incident never opens another one (closing is final);
 * - while a work order is under way the incident's status follows it;
 * - with no active work order, an incident whose alarms have all cleared is
 *   resolved; after a completed work order that is "verified by readings".
 */
import type { BuildingConfig } from '@/lib/buildingSchema';
import type { Alert, Severity } from '@/lib/monitoring/types';
import { canTransitionIncident, isIncidentOpen, type IncidentStatus, type WorkOrder } from '@/lib/platform';
import { affectedOf, groupAlerts, incidentIdFor, indexDrawing, pickPrimary, stableId, type DrawingIndex, type GroupableAlert } from './grouping';
import type { IncidentEvent, IncidentEventType, IncidentMember, IncidentRecord } from './types';

/** A resolved incident is reopened by the same fault on the same point for this long. */
export const REOPEN_WINDOW_MS = 24 * 3_600_000;
/** After a work order is completed, a member alarm may stay present this long before it reads "still out of limits". */
export const VERIFY_GRACE_MS = 15 * 60_000;

const RANK: Record<Severity, number> = { critical: 0, warning: 1, info: 2 };
const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

export type WorkOrderState = Pick<WorkOrder, 'id' | 'status' | 'completedAt'>;

export interface ReconcileInput {
  tenantId: string;
  building: BuildingConfig;
  /** The scope of a new incident when `scopeOf` does not say otherwise. */
  scope: string;
  /** The monitoring scope of each alarm (simulated alarms: their scenario run). A new incident takes its seed alarm's. */
  scopeOf?: (alert: Alert) => string;
  /** Every alarm listed for this view (present or cleared). */
  alerts: Alert[];
  /** Every stored incident of this view the store returned (any status). */
  existing: IncidentRecord[];
  workOrders: ReadonlyMap<string, WorkOrderState>;
  now: number;
  index?: DrawingIndex;
}

export interface IncidentChange {
  record: IncidentRecord;
  /** `updatedAt` of the stored copy this change is based on; null for a new incident. */
  basedOn: string | null;
}

export interface ReconcileResult {
  incidents: IncidentRecord[];
  changes: IncidentChange[];
  events: IncidentEvent[];
}

export function memberOf(alert: Alert, addedAt: string, scope?: string): IncidentMember {
  return {
    alertId: alert.id,
    sensorId: alert.sensorId,
    sensorName: alert.sensorName,
    sensorType: alert.sensorType,
    unit: alert.unit,
    faultType: alert.faultType,
    severity: alert.severity,
    title: alert.title,
    floorId: alert.floorId,
    floorName: alert.floorName,
    ...(alert.structureId ? { structureId: alert.structureId } : {}),
    ...(alert.structureName ? { structureName: alert.structureName } : {}),
    ...(alert.relatedNodeIds[0] ? { equipmentId: alert.relatedNodeIds[0] } : {}),
    startedAt: alert.startedAt,
    addedAt,
    ...(scope !== undefined ? { scope } : {}),
    condition: alert.condition,
    ...(alert.clearedAt ? { clearedAt: alert.clearedAt } : {}),
  };
}

export const asGroupable = (m: IncidentMember): GroupableAlert => ({
  id: m.alertId,
  sensorId: m.sensorId,
  sensorName: m.sensorName,
  sensorType: m.sensorType as GroupableAlert['sensorType'],
  faultType: m.faultType,
  severity: m.severity,
  floorId: m.floorId,
  structureId: m.structureId,
  startedAt: m.startedAt,
  title: m.title,
  equipmentId: m.equipmentId,
});

export function incidentTitle(members: IncidentMember[], primaryId: string | null): string {
  const primary = members.find((m) => m.alertId === primaryId) ?? members[0];
  if (!primary) return 'Incident';
  return members.length > 1 ? `${primary.title} + ${plural(members.length - 1, 'related alarm')}` : primary.title;
}

/** The status an incident takes while a work order is under way. */
function statusFor(order: WorkOrderState): IncidentStatus | null {
  if (order.status === 'in_progress' || order.status === 'completed') return 'in_progress';
  if (order.status === 'requested' || order.status === 'assigned' || order.status === 'on_hold') return 'dispatched';
  return null;
}

export function reconcile(input: ReconcileInput): ReconcileResult {
  const { tenantId, building, alerts, now } = input;
  const scopeOf = input.scopeOf ?? (() => input.scope);
  const index = input.index ?? indexDrawing(building);
  const nowIso = new Date(now).toISOString();
  const listed = new Map(alerts.map((a) => [a.id, a]));
  const stored = new Map(input.existing.map((r) => [r.id, r]));
  const records = input.existing.map((r) => structuredClone(r));
  const events: IncidentEvent[] = [];
  const created = new Set<string>();

  const event = (inc: IncidentRecord, type: IncidentEventType, key: string, text: string) =>
    events.push({ id: stableId('evt', `${inc.id}|${type}|${key}`), incidentId: inc.id, tenantId, at: nowIso, type, actor: 'system', text });
  /** A key that two requests reconciling the same stored copy share, so their events collapse into one. */
  const version = (inc: IncidentRecord) => stored.get(inc.id)?.updatedAt ?? 'new';

  const closedAlertIds = new Set(records.filter((r) => r.status === 'closed').flatMap((r) => r.alertIds));
  const live = records.filter((r) => r.status !== 'closed');

  // What the alarms of each incident are doing now.
  for (const inc of live) {
    for (const m of inc.detail.members) {
      const a = listed.get(m.alertId);
      if (a) {
        m.condition = a.condition;
        m.severity = a.severity;
        m.title = a.title;
        if (a.clearedAt) m.clearedAt = a.clearedAt;
        else delete m.clearedAt;
      } else if (m.condition === 'active') {
        // No longer listed: its fault is not in the readings any more.
        m.condition = 'cleared';
        m.clearedAt = nowIso;
      }
    }
  }

  const holder = new Map<string, IncidentRecord>();
  for (const inc of live) for (const id of inc.alertIds) if (!holder.has(id)) holder.set(id, inc);

  const ongoing = alerts.filter((a) => a.condition === 'active' && !closedAlertIds.has(a.id));
  for (const group of groupAlerts(building, ongoing, index)) {
    const members = group.alertIds.map((id) => listed.get(id)!);
    const sensors = new Set(members.map((a) => a.sensorId));
    const holds = (inc: IncidentRecord) => group.alertIds.some((id) => inc.alertIds.includes(id));

    let target = live
      .filter((inc) => isIncidentOpen(inc.status) && (holds(inc) || (inc.detail.kind === 'proactive' && inc.affectedSensorIds.some((s) => sensors.has(s)))))
      .sort((a, b) => a.openedAt.localeCompare(b.openedAt) || a.id.localeCompare(b.id))[0];

    if (!target) {
      const recurs = (inc: IncidentRecord) => {
        const at = inc.detail.resolution?.at;
        if (!at || now - Date.parse(at) > REOPEN_WINDOW_MS) return false;
        return inc.detail.members.some((m) => members.some((a) => a.sensorId === m.sensorId && a.faultType === m.faultType));
      };
      target = live
        .filter((inc) => inc.status === 'resolved' && (holds(inc) || recurs(inc)))
        .sort((a, b) => (b.detail.resolution?.at ?? '').localeCompare(a.detail.resolution?.at ?? '') || a.id.localeCompare(b.id))[0];
      if (target) {
        target.status = 'open';
        target.detail.resolution = null;
        event(target, 'reopened', version(target), 'Reopened — the fault is back in the readings.');
      }
    }

    if (!target) {
      const scope = scopeOf(listed.get(group.seedId)!);
      const id = incidentIdFor(tenantId, building.id, scope, group.seedId);
      if (stored.has(id)) continue; // a closed incident already stands for this seed alarm
      target = {
        id,
        tenantId,
        buildingId: building.id,
        scope,
        title: 'Incident',
        summary: null,
        severity: 'info',
        status: 'open',
        alertIds: [],
        affectedSensorIds: [],
        affectedEquipmentIds: [],
        openedAt: nowIso,
        updatedAt: nowIso,
        closedAt: null,
        costEstimate: null,
        workOrderId: null,
        detail: { kind: 'reactive', primaryAlertId: null, primaryReason: '', members: [], systemTypes: [], structureIds: [], floorIds: [], runbook: [], resolution: null },
      };
      records.push(target);
      live.push(target);
      created.add(id);
    }

    for (const a of members) {
      if (holder.has(a.id)) continue; // an alarm never moves between incidents
      holder.set(a.id, target);
      target.detail.members.push(memberOf(a, nowIso, scopeOf(a)));
      target.alertIds.push(a.id);
      if (!created.has(target.id)) event(target, 'alert-added', a.id, `Alarm added: ${a.title}.`);
    }
  }

  for (const inc of live) {
    if (inc.status === 'resolved') continue; // frozen as it was when resolved
    const d = inc.detail;
    d.members.sort((a, b) => a.startedAt.localeCompare(b.startedAt) || a.alertId.localeCompare(b.alertId));
    inc.alertIds = d.members.map((m) => m.alertId);

    if (d.members.length > 0) {
      const groupable = d.members.map(asGroupable);
      const picked = pickPrimary(index, groupable);
      d.primaryAlertId = picked.primaryId;
      d.primaryReason = picked.primaryReason;
      const affected = affectedOf(index, groupable, picked.primaryId);
      const keep = d.kind === 'proactive' && d.prediction ? [d.prediction.sensorId] : [];
      inc.affectedSensorIds = [...new Set([...keep, ...affected.sensorIds])];
      inc.affectedEquipmentIds = d.kind === 'proactive' ? [...new Set([...inc.affectedEquipmentIds, ...affected.equipmentIds])] : affected.equipmentIds;
      d.systemTypes = affected.systemTypes;
      d.structureIds = d.kind === 'proactive' ? [...new Set([...d.structureIds, ...affected.structureIds])] : affected.structureIds;
      d.floorIds = d.kind === 'proactive' ? [...new Set([...d.floorIds, ...affected.floorIds])] : affected.floorIds;
      const present = d.members.filter((m) => m.condition === 'active');
      inc.severity = (present.length > 0 ? present : d.members).reduce((worst, m) => (RANK[m.severity] < RANK[worst] ? m.severity : worst), 'info' as Severity);
      if (!d.titleEdited && d.kind === 'reactive') inc.title = incidentTitle(d.members, d.primaryAlertId);
      const primaryAlert = listed.get(picked.primaryId);
      if (primaryAlert && primaryAlert.runbook.length > 0) d.runbook = primaryAlert.runbook.map((s) => s.text);
    }

    if (created.has(inc.id)) {
      const primary = d.members.find((m) => m.alertId === d.primaryAlertId);
      event(inc, 'opened', 'opened', `Incident opened from ${plural(d.members.length, 'alarm')}${primary ? ` — probable cause: ${primary.title}` : ''}.`);
    }

    const order = inc.workOrderId ? input.workOrders.get(inc.workOrderId) : undefined;
    const anyPresent = d.members.some((m) => m.condition === 'active');
    const orderActive = !!order && order.status !== 'completed' && order.status !== 'cancelled';

    if (order && isIncidentOpen(inc.status)) {
      const follow = statusFor(order);
      if (follow && follow !== inc.status && canTransitionIncident(inc.status, follow)) inc.status = follow;
    }

    if (!isIncidentOpen(inc.status) || anyPresent || orderActive) continue;
    if (d.members.length > 0) {
      if (order?.status === 'completed') {
        d.resolution = { at: nowIso, how: 'verified', text: 'Fixed and verified by readings: every alarm of this incident has cleared.' };
      } else {
        d.resolution = { at: nowIso, how: 'readings', text: 'Readings are back inside limits: every alarm of this incident has cleared.' };
      }
    } else if (order?.status === 'completed') {
      // A proactive job with no alarm: nothing to verify against.
      d.resolution = { at: nowIso, how: 'manual', text: 'Work completed. No alarm was raised for this early warning, so there are no alarm readings to verify against.' };
    } else {
      continue;
    }
    inc.status = 'resolved';
    event(inc, 'resolved', version(inc), d.resolution.text);
  }

  // What actually changed.
  const changes: IncidentChange[] = [];
  const comparable = (r: IncidentRecord) => JSON.stringify({ ...r, updatedAt: '' });
  for (const inc of records) {
    const before = stored.get(inc.id);
    if (before && comparable(before) === comparable(inc)) continue;
    inc.updatedAt = nowIso;
    changes.push({ record: inc, basedOn: before?.updatedAt ?? null });
  }
  return { incidents: records, changes, events };
}

/**
 * The incident service: lists a building's incidents (bringing them in line
 * with the current alarms on the way), shows one, edits one, dispatches a work
 * order from one, opens one from an early warning.
 *
 * It only ever READS alarms, through the monitoring service's `getAlerts` —
 * the call `/api/alerts` itself makes — so alarms, their ids, counts and the
 * alerts API are exactly what they are without incidents.
 *
 * Lazy by design (docs/PLATFORM.md §1): nothing runs between requests. When
 * the incident store cannot be reached the list is a computed, read-only
 * grouping of the current alarms, with the same deterministic ids.
 */
import { z } from 'zod';
import type { BuildingConfig } from '@/lib/buildingSchema';
import { estimateIncidentCost } from '@/lib/costing/incident';
import type { CostBook, CostEstimate } from '@/lib/costing/types';
import { relatedNodes } from '@/lib/monitoring/related';
import { SHARED_SCOPE, alertScope, readableScopes, simulationFor } from '@/lib/monitoring/scope';
import type { MonitoringService } from '@/lib/monitoring/serviceCore';
import { SIMULATED_RETENTION_MS } from '@/lib/monitoring/store';
import type { Alert, SimulationState } from '@/lib/monitoring/types';
import type { PredictionService } from '@/lib/predict/service';
import type { Prediction } from '@/lib/predict/types';
import {
  IncidentStatusSchema,
  can,
  canTransitionIncident,
  isIncidentOpen,
  isWorkOrderFinal,
  requirePermission,
  type AuditRecorder,
  type Session,
  type WorkOrder,
  type WorkOrderPriority,
} from '@/lib/platform';
import { connectorInfo } from '@/lib/maintenance/registry';
import { BadRequestError, ConflictError, NotFoundError, type DispatchInput, type WorkOrderService } from '@/lib/maintenance/serviceCore';
import { CAUSE_FAULTS, indexDrawing, stableId, type DrawingIndex } from './grouping';
import { VERIFY_GRACE_MS, reconcile } from './reconcile';
import type { HandoffStore } from './store';
import { placeText } from './text';
import type {
  IncidentAlertView,
  IncidentDetailView,
  IncidentEquipmentView,
  IncidentEvent,
  IncidentRecord,
  IncidentTimelineEntry,
  IncidentVerification,
  IncidentView,
  IncidentsResponse,
  WorkOrderSummary,
} from './types';

export const INCIDENTS_DEGRADED = 'Incidents cannot be saved right now — this is a live grouping of the current alarms. Editing and sending work orders are unavailable.';

export const IncidentPatchSchema = z
  .object({
    status: IncidentStatusSchema.optional(),
    title: z.string().trim().min(1).max(200).optional(),
    summary: z.string().trim().max(2000).nullable().optional(),
    note: z.string().trim().min(1).max(2000).optional(),
  })
  .refine((p) => p.status !== undefined || p.title !== undefined || p.summary !== undefined || p.note !== undefined, { message: 'Nothing to change' });
export type IncidentPatch = z.infer<typeof IncidentPatchSchema>;

export interface RequestContext {
  simulation: SimulationState;
  /** Run ids of earlier simulator runs in this browser (as for /api/alerts). */
  history?: string[];
  now: number;
}

export interface IncidentServiceDeps {
  monitoring: Pick<MonitoringService, 'getAlerts'>;
  predictions?: Pick<PredictionService, 'getPredictions'>;
  getBuilding: (id: string) => Promise<BuildingConfig | null>;
  store: HandoffStore;
  workOrders: WorkOrderService;
  audit: AuditRecorder;
  /** The tenant's cost book (tariffs and assumptions). Without it incidents carry no dollar estimate. */
  costBook?: (tenantId: string, buildingId: string) => Promise<CostBook>;
  /** Maintenance systems whose work orders are test data (the stand-in). Only their orders are removed with simulated incidents. */
  testSystems?: readonly string[];
  log?: (message: string, err?: unknown) => void;
}

/** Old simulated incidents are looked for at most this often per server instance and tenant. */
export const PURGE_INTERVAL_MS = 3_600_000;
export const STILL_OUT_REASON = 'readings still out of limits after the fix';

/** The stored estimate of an incident whose fault is still on is refreshed at most this often. */
export const COST_REFRESH_MS = 5 * 60_000;

const RANK = { critical: 0, warning: 1, info: 2 } as const;
const LIFE_SAFETY = new Set(['fire-alarm', 'gas-leak', 'elevator-fault']);

interface Loaded {
  building: BuildingConfig;
  index: DrawingIndex;
  alerts: Map<string, Alert>;
  records: IncidentRecord[];
  orders: Map<string, WorkOrder>;
  degraded: boolean;
  generatedAt: string;
  /** Estimates computed just now, for incidents with an alarm present. */
  costs: Map<string, CostEstimate>;
}

export function summarizeOrder(o: WorkOrder): WorkOrderSummary {
  const info = connectorInfo(o.externalSystem);
  return {
    id: o.id,
    buildingId: o.buildingId,
    externalSystem: o.externalSystem,
    systemLabel: info.label,
    test: info.test,
    externalId: o.externalId,
    externalUrl: o.externalUrl ?? null,
    title: o.title,
    status: o.status,
    priority: o.priority,
    assignee: o.assignee ? { userId: o.assignee.userId ?? null, name: o.assignee.name } : null,
    eta: o.eta,
    labourHours: o.labourHours,
    attachmentCount: o.attachments.length,
    latestNotes: o.notes.slice(-3).map((n) => ({ author: n.author, body: n.body, createdAt: n.createdAt, source: n.source })),
    createdAt: o.createdAt,
    updatedAt: o.updatedAt,
    completedAt: o.completedAt ?? null,
    syncedAt: o.syncedAt ?? null,
    followUp: o.followUp ?? null,
  };
}

/** The reading that is still out of limits, in words: "Walk-in Freezer 1: 14.2 °F — above 0 °F". */
export function readingText(alert: Pick<Alert, 'sensorName' | 'currentValue' | 'unit' | 'threshold'>): string {
  const value = alert.currentValue == null ? 'no data' : `${Math.round(alert.currentValue * 10) / 10} ${alert.unit}`.trim();
  return `${alert.sensorName}: ${value}${alert.threshold?.label ? ` — ${alert.threshold.label}` : ''}`;
}

function verificationOf(r: IncidentRecord, order: WorkOrder | undefined, now: number): IncidentVerification | null {
  if (!order || order.status === 'cancelled') return null;
  const present = r.detail.members.some((m) => m.condition === 'active');
  if (r.status === 'resolved' && r.detail.resolution?.how === 'verified') {
    return { state: 'verified', at: r.detail.resolution.at, text: 'Fixed — verified by readings' };
  }
  if (!isIncidentOpen(r.status)) return null;
  if (order.status === 'completed') {
    if (!present) return null;
    const since = Date.parse(order.completedAt ?? order.updatedAt);
    return now - since < VERIFY_GRACE_MS
      ? { state: 'verifying', at: order.completedAt ?? order.updatedAt, text: 'Fixed — verifying: waiting for the readings to return inside limits' }
      : { state: 'still-out-of-limits', at: order.completedAt ?? order.updatedAt, text: 'Still out of limits after the fix' };
  }
  // Reopened for another look and the fault is still in the readings: it is still the same finding.
  if (present && order.followUp?.state === 'reopened') {
    return { state: 'still-out-of-limits', at: order.followUp.completedAt, text: 'Still out of limits after the fix' };
  }
  if (!present && r.detail.members.length > 0) {
    return { state: 'readings-normal', at: new Date(now).toISOString(), text: 'Readings are back inside limits — waiting for the work order to be completed' };
  }
  return null;
}

export function dispatchPriority(r: IncidentRecord): WorkOrderPriority {
  const primary = r.detail.members.find((m) => m.alertId === r.detail.primaryAlertId);
  if (r.severity === 'critical') return primary && LIFE_SAFETY.has(primary.faultType) ? 'emergency' : 'high';
  return r.severity === 'warning' ? 'normal' : 'low';
}

export function createIncidentService(deps: IncidentServiceDeps) {
  const log = deps.log ?? ((m, e) => console.warn(m, e ?? ''));
  const drawings = new WeakMap<BuildingConfig, DrawingIndex>();
  const indexOf = (b: BuildingConfig) => {
    let hit = drawings.get(b);
    if (!hit) drawings.set(b, (hit = indexDrawing(b)));
    return hit;
  };
  // A building's configuration changes rarely; alarms are evaluated every few seconds.
  const buildings = new Map<string, { at: number; value: BuildingConfig }>();
  // Kept per tenant: a building id of one organisation must never answer for another.
  async function buildingOf(tenantId: string, id: string): Promise<BuildingConfig | null> {
    const key = `${tenantId}|${id}`;
    const hit = buildings.get(key);
    if (hit && Date.now() - hit.at < 60_000) return hit.value;
    const value = await deps.getBuilding(id);
    if (value) {
      if (buildings.size > 20) buildings.clear();
      buildings.set(key, { at: Date.now(), value });
    }
    return value;
  }

  /**
   * "Still out of limits after the fix" goes back to the technician. For every
   * incident of THIS requester's view (so never one whose simulation they
   * cannot see): a job completed longer ago than the verification period while
   * an alarm is still present is marked "needs another look" — the job itself
   * stays completed until its technician reopens it — and a mark that is no
   * longer true (the alarms cleared) is withdrawn.
   */
  async function followUp(records: IncidentRecord[], orders: Map<string, WorkOrder>, alerts: Map<string, Alert>, now: number) {
    for (const r of records) {
      const order = r.workOrderId ? orders.get(r.workOrderId) : undefined;
      if (!order) continue;
      const present = r.detail.members.filter((m) => m.condition === 'active');
      try {
        if (order.status === 'completed' && order.completedAt && isIncidentOpen(r.status) && present.length > 0) {
          if (now - Date.parse(order.completedAt) < VERIFY_GRACE_MS) continue;
          if (order.followUp && order.followUp.completedAt === order.completedAt) continue;
          const primary = present.find((m) => m.alertId === r.detail.primaryAlertId) ?? present[0];
          const alert = alerts.get(primary.alertId);
          orders.set(order.id, await deps.workOrders.flagFollowUp(order, { reason: STILL_OUT_REASON, reading: alert ? readingText(alert) : primary.sensorName }));
        } else if (order.followUp?.state === 'needs-another-look' && (present.length === 0 || !isIncidentOpen(r.status))) {
          orders.set(order.id, await deps.workOrders.clearFollowUp(order));
        }
      } catch (err) {
        log('incidents: could not update the "needs another look" mark', err);
      }
    }
  }

  const lastPurge = new Map<string, number>();
  /**
   * Simulated incidents (and the test work orders raised for them) are kept as
   * long as simulated alarms are (`SIMULATED_RETENTION_MS`), then removed —
   * lazily, on a request, because nothing runs between requests.
   */
  async function purgeExpired(tenantId: string, now: number): Promise<{ incidents: number; workOrders: number }> {
    const cutoff = new Date(now - SIMULATED_RETENTION_MS).toISOString();
    const removed = await deps.store.deleteSimulatedIncidents({ tenantId, updatedBefore: cutoff }, deps.testSystems ?? []);
    await deps.workOrders.removeFromTestSystems(removed.workOrders);
    if (removed.incidentIds.length > 0) {
      await deps.audit({
        tenantId,
        actorLabel: 'Twin (test-data retention)',
        action: 'simulator.test_data_purge',
        target: { type: 'simulation', id: null },
        detail: { incidents: removed.incidentIds.length, workOrders: removed.workOrders.length, olderThan: cutoff, what: 'simulated incidents and their test work orders' },
      });
    }
    return { incidents: removed.incidentIds.length, workOrders: removed.workOrders.length };
  }
  function purgeSometimes(tenantId: string, now: number) {
    const wall = Date.now();
    if (wall - (lastPurge.get(tenantId) ?? 0) < PURGE_INTERVAL_MS) return;
    lastPurge.set(tenantId, wall);
    purgeExpired(tenantId, now).catch((err) => log('incidents: purge of old simulated incidents failed', err));
  }

  /** Alarms → incidents for one building, as this requester may see them. */
  async function load(session: Session, buildingId: string, ctx: RequestContext): Promise<Loaded | null> {
    const [result, building] = await Promise.all([
      deps.monitoring.getAlerts(buildingId, ctx.simulation, ctx.now, ctx.history ?? []),
      buildingOf(session.tenantId, buildingId),
    ]);
    if (!result || !building) return null;
    const simulation = simulationFor(buildingId, ctx.simulation);
    const scopes = readableScopes(buildingId, simulation);
    // Alarms of earlier simulator runs are listed under `<id>~<scope>`: history, not part of any current incident.
    const alerts = result.response.alerts.filter((a) => !a.id.includes('~'));
    // Two views, never mixed: the real alarms, and this requester's simulated ones (all their scenario runs together).
    const scopeOf = (a: Alert) => alertScope(a, simulation);
    const views = [
      { scope: SHARED_SCOPE, alerts: alerts.filter((a) => scopeOf(a) === SHARED_SCOPE), owns: (r: IncidentRecord) => r.scope === SHARED_SCOPE },
      { scope: scopes.find((s) => s !== SHARED_SCOPE) ?? '', alerts: alerts.filter((a) => scopeOf(a) !== SHARED_SCOPE), owns: (r: IncidentRecord) => r.scope !== SHARED_SCOPE },
    ].filter((v, i) => i === 0 || scopes.length > 1);
    const index = indexOf(building);
    const tenantId = session.tenantId;
    const costs = new Map<string, CostEstimate>();
    const base = { building, index, alerts: new Map(alerts.map((a) => [a.id, a])), generatedAt: result.response.generatedAt, costs };

    /**
     * Dollars: while an alarm of an incident is present its cost is estimated
     * from the alarms as they are now; the figure is stored (at most every few
     * minutes, and when the alarms of the incident change) so that it is still
     * there once the fault has cleared — a cleared fault can no longer be costed.
     */
    const costIncidents = async (records: IncidentRecord[], persist: boolean) => {
      const active = records.filter((r) => isIncidentOpen(r.status) && r.detail.members.some((m) => m.condition === 'active'));
      if (!deps.costBook || active.length === 0) return;
      try {
        const book = await deps.costBook(tenantId, buildingId);
        for (const r of active) {
          const estimate = estimateIncidentCost(
            { id: r.id, buildingId, alertIds: r.alertIds, title: r.title, status: r.status },
            { book, building, alerts, now: ctx.now, realSensorIds: result.response.realSensorIds ?? [] },
          );
          costs.set(r.id, estimate);
          const due = !r.costEstimate || !r.detail.costAt || ctx.now - Date.parse(r.detail.costAt) >= COST_REFRESH_MS || r.detail.costAt < r.updatedAt;
          if (persist && due) {
            const at = new Date(ctx.now).toISOString();
            await deps.store.setIncidentCost(tenantId, r.id, estimate.money, at);
            r.detail.costAt = at;
          }
          r.costEstimate = estimate.money;
        }
      } catch (err) {
        log('incidents: cost estimate unavailable', err);
      }
    };

    try {
      const existing = await deps.store.listIncidents(tenantId, buildingId, scopes);
      const orderIds = [...new Set(existing.map((r) => r.workOrderId).filter((id): id is string => !!id))];
      const fetched = await deps.store.getWorkOrders(tenantId, orderIds);
      const orders = new Map((await Promise.all(fetched.map((o) => deps.workOrders.syncIfStale(o)))).map((o) => [o.id, o]));

      const records: IncidentRecord[] = [];
      const events: IncidentEvent[] = [];
      for (const view of views) {
        const outcome = reconcile({
          tenantId, building, scope: view.scope, scopeOf, index, now: ctx.now,
          alerts: view.alerts,
          existing: existing.filter(view.owns),
          workOrders: orders,
        });
        const lost = new Set<string>();
        for (const change of outcome.changes) {
          // False: another request stored its version first — ours is identical or a moment behind.
          if (!(await deps.store.saveIncident(change))) lost.add(change.record.id);
        }
        events.push(...outcome.events.filter((e) => !lost.has(e.incidentId)));
        records.push(...outcome.incidents);
      }
      if (events.length > 0) await deps.store.addEvents(events);
      await followUp(records, orders, base.alerts, ctx.now);
      await costIncidents(records, true);
      purgeSometimes(tenantId, ctx.now);
      return { ...base, records, orders, degraded: false };
    } catch (err) {
      log('incidents: store unavailable, serving a computed grouping', err);
      const records = views.flatMap(
        (view) => reconcile({ tenantId, building, scope: view.scope, scopeOf, index, now: ctx.now, alerts: view.alerts, existing: [], workOrders: new Map() }).incidents,
      );
      await costIncidents(records, false);
      return { ...base, records, orders: new Map(), degraded: true };
    }
  }

  function toView(r: IncidentRecord, loaded: Loaded, session: Session, now: number): IncidentView {
    const { building, index } = loaded;
    const d = r.detail;
    const structures = new Map((building.structures ?? []).map((s) => [s.id, s.name]));
    const floors = new Map(building.floors.map((f) => [f.id, f]));
    const primary = d.members.find((m) => m.alertId === d.primaryAlertId) ?? null;
    const primaryNode = primary?.equipmentId ? index.graph.nodes.get(primary.equipmentId) : undefined;
    const order = r.workOrderId ? loaded.orders.get(r.workOrderId) : undefined;
    return {
      id: r.id,
      buildingId: r.buildingId,
      scope: r.scope,
      simulated: r.scope !== '',
      kind: d.kind,
      title: r.title,
      summary: r.summary ?? null,
      severity: r.severity,
      status: r.status,
      openedAt: r.openedAt,
      updatedAt: r.updatedAt,
      closedAt: r.closedAt ?? null,
      primaryAlertId: d.primaryAlertId,
      probableCause: primary
        ? {
            alertId: primary.alertId,
            title: primary.title,
            sensorId: primary.sensorId,
            sensorName: primary.sensorName,
            equipmentId: primaryNode?.id ?? null,
            equipmentName: primaryNode?.name ?? null,
            reason: d.primaryReason,
          }
        : null,
      alertIds: r.alertIds,
      alertCount: d.members.length,
      activeAlertCount: d.members.filter((m) => m.condition === 'active').length,
      systemTypes: d.systemTypes,
      affectedSensorIds: r.affectedSensorIds,
      affectedEquipmentIds: r.affectedEquipmentIds,
      affectedStructures: d.structureIds.map((id) => ({ id, name: structures.get(id) ?? id })),
      affectedFloors: d.floorIds.map((id) => ({ id, name: floors.get(id)?.name ?? id, structureId: floors.get(id)?.structureId ?? null })),
      // Dollar figures only for roles that may see them.
      ...(can(session.user.role, 'financials.view') ? { costEstimate: r.costEstimate ?? null } : {}),
      workOrderId: r.workOrderId ?? null,
      workOrder: order ? summarizeOrder(order) : null,
      verification: verificationOf(r, order, now),
      resolution: d.resolution ?? null,
      suggestedAction: d.suggestedAction ?? null,
      readOnly: loaded.degraded,
    };
  }

  function placeLine(r: IncidentRecord, loaded: Loaded): string {
    const { building, index } = loaded;
    const d = r.detail;
    const primary = d.members.find((m) => m.alertId === d.primaryAlertId) ?? d.members[0];
    const node = index.graph.nodes.get(primary?.equipmentId ?? r.affectedEquipmentIds[0] ?? '');
    const floor = building.floors.find((f) => f.id === (primary?.floorId ?? d.floorIds[0]));
    const structure = (building.structures ?? []).find((s) => s.id === (primary?.structureId ?? floor?.structureId ?? d.structureIds[0]));
    return [placeText(structure?.name, floor?.name), node?.name].filter(Boolean).join(' · ');
  }

  function draftOf(r: IncidentRecord, loaded: Loaded): IncidentDetailView['dispatchDraft'] {
    const d = r.detail;
    const primaryAlert = d.primaryAlertId ? loaded.alerts.get(d.primaryAlertId) : undefined;
    const lines: string[] = [];
    if (d.kind === 'proactive') {
      lines.push('PROACTIVE — no alarm yet. An early warning shows this point moving away from what it should read.');
      if (r.summary) lines.push(r.summary);
      if (d.suggestedAction) lines.push(`Suggested action: ${d.suggestedAction}`);
    } else {
      const primary = d.members.find((m) => m.alertId === d.primaryAlertId);
      if (primary) lines.push(`Probable cause: ${primary.title}.`);
      if (primaryAlert) {
        lines.push(primaryAlert.summary);
        if (primaryAlert.evidence.length > 0) lines.push('What the readings show:', ...primaryAlert.evidence.slice(0, 4).map((e) => `- ${e}`));
        if (primaryAlert.impact) lines.push(`Impact: ${primaryAlert.impact}`);
      }
      if (d.members.length > 1) {
        lines.push(`Related alarms (${d.members.length - 1}):`, ...d.members.filter((m) => m.alertId !== d.primaryAlertId).slice(0, 8).map((m) => `- ${m.title} (${m.floorName})`));
        if (d.primaryReason) lines.push(`Why this cause: ${d.primaryReason}`);
      }
    }
    const where = placeLine(r, loaded);
    if (where) lines.push(`Where: ${where}`);
    if (r.scope !== '') lines.push('TEST DATA — this incident comes from a simulated fault.');
    return { title: r.title, description: lines.join('\n'), priority: dispatchPriority(r), location: where };
  }

  async function toDetail(r: IncidentRecord, loaded: Loaded, session: Session, now: number): Promise<IncidentDetailView> {
    const { building, index } = loaded;
    const d = r.detail;
    const view = toView(r, loaded, session, now);
    const floorByNumber = new Map(building.floors.map((f) => [f.number, f]));
    const structures = new Map((building.structures ?? []).map((s) => [s.id, s.name]));
    const order = r.workOrderId ? loaded.orders.get(r.workOrderId) : undefined;
    const simulated = r.scope !== '';

    const alerts: IncidentAlertView[] = d.members.map((m) => {
      const listed = loaded.alerts.get(m.alertId);
      return { ...m, isPrimary: m.alertId === d.primaryAlertId, listed: !!listed, workflow: listed?.workflow ?? null };
    });

    const sources = new Set(d.members.map((m) => m.equipmentId).filter((id): id is string => !!id));
    const primary = d.members.find((m) => m.alertId === d.primaryAlertId);
    const dependency = new Map(
      primary?.equipmentId && CAUSE_FAULTS.has(primary.faultType) ? index.dependents(primary.equipmentId).map((x) => [x.id, x.dependency] as const) : [],
    );
    const equipment: IncidentEquipmentView[] = [];
    for (const id of r.affectedEquipmentIds) {
      const node = index.graph.nodes.get(id);
      if (!node) continue;
      const floor = floorByNumber.get(node.floor);
      const structureId = floor?.structureId ?? null;
      const isSource = sources.has(id) || d.kind === 'proactive';
      equipment.push({
        id, name: node.name, systemType: node.systemType, nodeType: node.nodeType,
        floorId: floor?.id ?? null, floorName: floor?.name ?? null,
        structureId, structureName: structureId ? structures.get(structureId) ?? null : null,
        role: isSource ? 'source' : 'dependent',
        ...(!isSource && dependency.has(id) ? { dependency: dependency.get(id) } : {}),
      });
    }

    let events: IncidentEvent[] = [];
    if (!loaded.degraded) {
      try {
        events = await deps.store.listEvents(r.tenantId, r.id);
      } catch (err) {
        log('incidents: timeline unavailable', err);
      }
    }
    const kindOf: Record<string, IncidentTimelineEntry['kind']> = { note: 'note', dispatched: 'workorder', workorder: 'workorder', 'alert-added': 'alert', 'alerts-cleared': 'alert' };
    const orderIsTest = order ? connectorInfo(order.externalSystem).test : false;
    const timeline: IncidentTimelineEntry[] = [
      ...d.members.map((m) => ({ id: `raised:${m.alertId}`, at: m.startedAt, kind: 'alert' as const, actor: 'system', text: `Alarm raised: ${m.title}`, test: simulated })),
      ...d.members
        .filter((m) => m.condition === 'cleared' && m.clearedAt)
        .map((m) => ({ id: `cleared:${m.alertId}`, at: m.clearedAt!, kind: 'alert' as const, actor: 'system', text: `Readings back inside limits: ${m.sensorName}`, test: simulated })),
      ...events.map((e) => ({ id: e.id, at: e.at, kind: kindOf[e.type] ?? ('status' as const), actor: e.actor, text: e.text, test: e.type === 'workorder' ? orderIsTest : simulated && e.actor === 'system' })),
      ...(order?.notes ?? []).map((n) => ({ id: `note:${n.id}`, at: n.createdAt, kind: 'technician-note' as const, actor: n.author, text: n.body, test: orderIsTest })),
    ].sort((a, b) => a.at.localeCompare(b.at) || a.id.localeCompare(b.id));

    return {
      ...view,
      alerts,
      equipment,
      relatedSensorIds: (d.primaryAlertId ? loaded.alerts.get(d.primaryAlertId)?.relatedSensorIds : undefined) ?? [],
      runbook: d.runbook,
      prediction: d.prediction ?? null,
      ...(can(session.user.role, 'financials.view') ? { costBreakdown: loaded.costs.get(r.id) ?? null } : {}),
      timeline,
      workOrderDetail: order ?? null,
      dispatchDraft: draftOf(r, loaded),
    };
  }

  /** The stored (or computed) incident with everything needed to act on it; null when the requester may not see it. */
  async function find(session: Session, id: string, ctx: RequestContext, buildingHint?: string | null): Promise<{ record: IncidentRecord; loaded: Loaded } | null> {
    let buildingId = buildingHint ?? null;
    try {
      const stored = await deps.store.getIncident(session.tenantId, id);
      if (stored) buildingId = stored.buildingId;
    } catch {
      /* the store is down: fall back to the hint and the computed grouping */
    }
    if (!buildingId) return null;
    const loaded = await load(session, buildingId, ctx);
    // `load` only returns incidents of scopes this requester may read.
    const record = loaded?.records.find((r) => r.id === id);
    return loaded && record ? { record, loaded } : null;
  }

  return {
    /** `GET /api/incidents?buildingId=…` */
    async list(session: Session | null, buildingId: string, ctx: RequestContext): Promise<IncidentsResponse | null> {
      const s = requirePermission(session, 'view');
      const loaded = await load(s, buildingId, ctx);
      if (!loaded) return null;
      const views = loaded.records.map((r) => toView(r, loaded, s, ctx.now));
      const open = views
        .filter((v) => isIncidentOpen(v.status))
        .sort((a, b) => RANK[a.severity] - RANK[b.severity] || a.openedAt.localeCompare(b.openedAt) || a.id.localeCompare(b.id));
      const done = views.filter((v) => !isIncidentOpen(v.status)).sort((a, b) => b.updatedAt.localeCompare(a.updatedAt) || a.id.localeCompare(b.id));
      return {
        buildingId,
        generatedAt: loaded.generatedAt,
        incidents: [...open, ...done.slice(0, 50)],
        openCount: open.length,
        ...(loaded.degraded ? { degraded: INCIDENTS_DEGRADED } : {}),
      };
    },

    /** `GET /api/incidents/[id]` */
    async get(session: Session | null, id: string, ctx: RequestContext, buildingHint?: string | null): Promise<IncidentDetailView | null> {
      const s = requirePermission(session, 'view');
      const found = await find(s, id, ctx, buildingHint);
      return found ? toDetail(found.record, found.loaded, s, ctx.now) : null;
    },

    /** `PATCH /api/incidents/[id]` — status, title, summary, a note. */
    async update(session: Session | null, id: string, patch: IncidentPatch, ctx: RequestContext): Promise<IncidentDetailView> {
      const s = requirePermission(session, 'incidents.manage');
      const found = await find(s, id, ctx);
      if (!found) throw new NotFoundError('Incident');
      const { loaded } = found;
      if (loaded.degraded) throw new ConflictError(INCIDENTS_DEGRADED);
      const record = structuredClone(found.record);
      const basedOn = record.updatedAt;
      const nowIso = new Date(ctx.now).toISOString();
      const events: IncidentEvent[] = [];
      const event = (type: IncidentEvent['type'], text: string) =>
        events.push({ id: globalThis.crypto.randomUUID(), incidentId: id, tenantId: s.tenantId, at: nowIso, type, actor: s.user.name, text });
      const changed: Record<string, unknown> = {};

      if (patch.title !== undefined && patch.title !== record.title) {
        changed.title = { from: record.title, to: patch.title };
        record.title = patch.title;
        record.detail.titleEdited = true;
        event('edited', `Title changed to “${patch.title}”.`);
      }
      if (patch.summary !== undefined && (patch.summary || null) !== (record.summary ?? null)) {
        record.summary = patch.summary || null;
        changed.summary = true;
        event('edited', 'Summary updated.');
      }
      if (patch.status !== undefined && patch.status !== record.status) {
        const from = record.status;
        const to = patch.status;
        if (!canTransitionIncident(from, to)) throw new ConflictError(`An incident that is ${from.replace('_', ' ')} cannot be set to ${to.replace('_', ' ')}`);
        const order = record.workOrderId ? loaded.orders.get(record.workOrderId) : undefined;
        const orderActive = !!order && !isWorkOrderFinal(order.status);
        const present = record.detail.members.some((m) => m.condition === 'active');
        if (orderActive && to !== 'closed' && to !== 'resolved') throw new ConflictError('While a work order is under way the incident follows its status');
        if (to === 'resolved' && present) {
          throw new ConflictError('An alarm of this incident is still present. It resolves by itself when the readings return to normal; close it if no further work is planned.');
        }
        record.status = to;
        if (to === 'resolved') record.detail.resolution = { at: nowIso, how: 'manual', text: `Marked resolved by ${s.user.name}.`, by: s.user.name };
        if (to === 'open') record.detail.resolution = null;
        if (to === 'closed') record.closedAt = nowIso;
        changed.status = { from, to };
        event(to === 'resolved' ? 'resolved' : to === 'open' && from === 'resolved' ? 'reopened' : 'status', `Status: ${from.replace('_', ' ')} → ${to.replace('_', ' ')}.`);
      }
      if (patch.note) event('note', patch.note);

      if (Object.keys(changed).length > 0) {
        record.updatedAt = nowIso;
        if (!(await deps.store.saveIncident({ record, basedOn }))) throw new ConflictError('This incident was changed by someone else a moment ago — reload and try again');
      }
      if (events.length > 0) await deps.store.addEvents(events);
      await deps.audit({
        session: s,
        action: changed.status && record.status === 'closed' ? 'incident.close' : patch.note && Object.keys(changed).length === 0 ? 'incident.note' : 'incident.update',
        target: { type: 'incident', id },
        buildingId: record.buildingId,
        detail: { ...changed, ...(patch.note ? { note: patch.note.slice(0, 200) } : {}) },
      });
      return toDetail(record, loaded, s, ctx.now);
    },

    /** `POST /api/incidents/[id]/dispatch` — sends a work order to the maintenance system. */
    async dispatch(session: Session | null, id: string, input: DispatchInput, ctx: RequestContext, twinOrigin?: string | null): Promise<IncidentDetailView> {
      const s = requirePermission(session, 'workorders.dispatch');
      const found = await find(s, id, ctx);
      if (!found) throw new NotFoundError('Incident');
      const { loaded } = found;
      if (loaded.degraded) throw new ConflictError(INCIDENTS_DEGRADED);
      const record = structuredClone(found.record);
      if (!isIncidentOpen(record.status)) throw new ConflictError(`This incident is ${record.status} — reopen it before sending a work order`);
      const current = record.workOrderId ? loaded.orders.get(record.workOrderId) : undefined;
      if (current && !isWorkOrderFinal(current.status)) throw new ConflictError('A work order is already under way for this incident');

      const order = await deps.workOrders.dispatch(s, input, {
        buildingId: record.buildingId,
        incidentId: record.id,
        location: placeLine(record, loaded) || null,
        affectedEquipmentIds: record.affectedEquipmentIds,
        twinUrl: `${twinOrigin ?? ''}/alerts?incident=${encodeURIComponent(record.id)}`,
      });

      const nowIso = new Date(ctx.now).toISOString();
      const basedOn = record.updatedAt;
      record.workOrderId = order.id;
      if (canTransitionIncident(record.status, 'dispatched')) record.status = 'dispatched';
      record.updatedAt = nowIso;
      if (!(await deps.store.saveIncident({ record, basedOn }))) {
        // Changed underneath us (a poll reconciled it): write the link onto the stored copy.
        const latest = await deps.store.getIncident(s.tenantId, id);
        if (latest) {
          const again = { ...latest, workOrderId: order.id, status: canTransitionIncident(latest.status, 'dispatched') ? ('dispatched' as const) : latest.status, updatedAt: nowIso };
          await deps.store.saveIncident({ record: again, basedOn: latest.updatedAt });
        }
      }
      const label = connectorInfo(order.externalSystem).label;
      await deps.store.addEvents([
        {
          id: globalThis.crypto.randomUUID(), incidentId: id, tenantId: s.tenantId, at: nowIso, type: 'dispatched', actor: s.user.name,
          text: `Work order ${order.externalId ?? ''} sent to ${label}${order.assignee ? ` for ${order.assignee.name}` : ''} (${order.priority} priority).`,
        },
      ]);
      await deps.audit({
        session: s, action: 'incident.dispatch', target: { type: 'incident', id }, buildingId: record.buildingId,
        detail: { workOrderId: order.id, system: order.externalSystem, assignee: order.assignee?.userId ?? null },
      });
      loaded.orders.set(order.id, order);
      return toDetail(record, loaded, s, ctx.now);
    },

    purgeExpired,

    /**
     * The simulator's "Reset all": removes the simulated incidents of the given
     * simulator runs (the requester's own — the route takes them from the
     * requester's simulator cookies) and the TEST work orders raised for them,
     * in the mirror and in the stand-in maintenance system. Nothing that comes
     * from real alarms can match: see `HandoffStore.deleteSimulatedIncidents`.
     */
    async removeSimulated(session: Session | null, runIds: string[]): Promise<{ incidents: number; workOrders: number }> {
      const s = requirePermission(session, 'simulator.run');
      const scopes = [...new Set(runIds.filter((id) => id !== SHARED_SCOPE))];
      if (scopes.length === 0) return { incidents: 0, workOrders: 0 };
      const removed = await deps.store.deleteSimulatedIncidents({ tenantId: s.tenantId, scopes }, deps.testSystems ?? []);
      await deps.workOrders.removeFromTestSystems(removed.workOrders);
      await deps.audit({
        session: s,
        action: 'simulator.test_data_clear',
        target: { type: 'simulation', id: null },
        detail: { runs: scopes.length, incidents: removed.incidentIds.length, workOrders: removed.workOrders.length, what: 'simulated incidents and their test work orders', sessionId: s.id },
      });
      return { incidents: removed.incidentIds.length, workOrders: removed.workOrders.length };
    },

    /** `POST /api/incidents` — a proactive incident from an early warning on one point. */
    async openFromPrediction(session: Session | null, buildingId: string, sensorId: string, ctx: RequestContext): Promise<IncidentDetailView> {
      const s = requirePermission(session, 'incidents.manage');
      if (!deps.predictions) throw new ConflictError('Early warnings are not available');
      const [predicted, building] = await Promise.all([deps.predictions.getPredictions(buildingId, ctx.simulation, ctx.now), buildingOf(s.tenantId, buildingId)]);
      if (!predicted || !building) throw new NotFoundError('Building');
      const p: Prediction | undefined = predicted.predictions.find((x) => x.sensorId === sensorId);
      if (!p) throw new BadRequestError('There is no early warning on this point right now');

      const scope = alertScope({ buildingId, sensorId }, simulationFor(buildingId, ctx.simulation));
      const id = stableId('inc', `${s.tenantId}|${buildingId}|${scope}|early-warning|${sensorId}|${p.startedAt}`);
      const floor = building.floors.find((f) => f.id === p.floorId);
      const sensor = floor?.sensors.find((x) => x.id === sensorId);
      const structure = (building.structures ?? []).find((x) => x.id === floor?.structureId);
      const nodes = floor && sensor ? relatedNodes(building, { sensor, floor, structure }) : [];
      const index = indexOf(building);
      const equipmentName = index.graph.nodes.get(nodes[0] ?? '')?.name;
      const where = placeText(p.structureName, p.floorName);
      const nowIso = new Date(ctx.now).toISOString();
      const record: IncidentRecord = {
        id, tenantId: s.tenantId, buildingId, scope,
        title: `Early warning: ${p.sensorName} ${p.kind === 'drifting-up' ? 'is drifting up' : p.kind === 'drifting-down' ? 'is drifting down' : 'is off its expected value'}`,
        summary: p.summary,
        severity: p.etaHours !== undefined ? 'warning' : 'info',
        status: 'open',
        alertIds: [],
        affectedSensorIds: [sensorId],
        affectedEquipmentIds: nodes.slice(0, 2),
        openedAt: nowIso, updatedAt: nowIso, closedAt: null, costEstimate: null, workOrderId: null,
        detail: {
          kind: 'proactive', primaryAlertId: null,
          primaryReason: 'Opened by a person from an early warning: no alarm has been raised.',
          members: [],
          systemTypes: [p.sensorType],
          structureIds: p.structureId ? [p.structureId] : [],
          floorIds: [p.floorId],
          runbook: [],
          suggestedAction: `Inspect ${p.sensorName}${where ? ` (${where})` : ''}${equipmentName ? ` and ${equipmentName}, which serves it,` : ''} before ${p.limit ? `the reading reaches the ${p.limit.label.toLowerCase()}` : 'it turns into an alarm'}. ${p.reason}`,
          prediction: {
            sensorId, sensorName: p.sensorName, summary: p.summary, startedAt: p.startedAt, confidence: p.confidence,
            ...(p.breachAt ? { breachAt: p.breachAt } : {}), ...(p.limit ? { limitLabel: p.limit.label } : {}),
          },
          resolution: null,
        },
      };
      const stored = await deps.store.saveIncident({ record, basedOn: null });
      if (stored) {
        await deps.store.addEvents([
          { id: globalThis.crypto.randomUUID(), incidentId: id, tenantId: s.tenantId, at: nowIso, type: 'opened', actor: s.user.name, text: `Proactive incident opened from an early warning on ${p.sensorName}.` },
        ]);
        await deps.audit({ session: s, action: 'incident.open', target: { type: 'incident', id }, buildingId, detail: { from: 'early-warning', sensorId } });
      }
      const found = await find(s, id, ctx, buildingId);
      if (!found) throw new NotFoundError('Incident');
      return toDetail(found.record, found.loaded, s, ctx.now);
    },
  };
}

export type IncidentService = ReturnType<typeof createIncidentService>;

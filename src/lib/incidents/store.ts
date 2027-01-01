/**
 * Where incidents, their timeline and the mirrored work orders are kept.
 * Pure types plus the in-memory implementation (the reference behaviour, used
 * by the tests); Postgres is `pgStore.ts`.
 */
import type { Money, WorkOrder } from '@/lib/platform';
import type { IncidentChange } from './reconcile';
import type { IncidentEvent, IncidentRecord } from './types';

export interface Technician {
  id: string;
  name: string;
  email: string;
}

/** A mirrored work order that was deleted as test data: what is needed to remove it from the test system too. */
export interface RemovedWorkOrder {
  id: string;
  tenantId: string;
  externalSystem: string;
  externalId: string | null;
}

/**
 * Which simulated incidents to remove. Both forms are bound to one tenant and —
 * in the store itself, whatever the caller passes — to incidents with a
 * non-empty scope (a simulator run): an incident of real alarms has scope ''
 * and can never match.
 */
export type SimulatedFilter =
  | { tenantId: string; scopes: string[] }
  /** Not changed since (retention), and no work order of theirs changed since either. */
  | { tenantId: string; updatedBefore: string };

export interface HandoffStore {
  /** Incidents of a building in the given scopes: everything not closed, and what closed in the last 30 days. */
  listIncidents(tenantId: string, buildingId: string, scopes: string[]): Promise<IncidentRecord[]>;
  getIncident(tenantId: string, id: string): Promise<IncidentRecord | null>;
  /**
   * Stores a new incident, or updates one — only if the stored copy is still
   * the one the change was based on. False: somebody else got there first
   * (nothing written; the next request sees their version).
   */
  saveIncident(change: IncidentChange): Promise<boolean>;
  /**
   * Stores the dollar estimate and when it was computed. A write of its own:
   * it does not count as a change of the incident (`updatedAt` stays).
   */
  setIncidentCost(tenantId: string, id: string, cost: Money, at: string): Promise<void>;
  /** Appends timeline entries; one that is already there (same id) is skipped. */
  addEvents(events: IncidentEvent[]): Promise<void>;
  listEvents(tenantId: string, incidentId: string): Promise<IncidentEvent[]>;

  insertWorkOrder(order: WorkOrder): Promise<void>;
  /** Writes the mirror back: columns, and any note not stored yet. */
  saveWorkOrder(order: WorkOrder): Promise<void>;
  getWorkOrder(tenantId: string, id: string): Promise<WorkOrder | null>;
  getWorkOrders(tenantId: string, ids: string[]): Promise<WorkOrder[]>;
  /** By its id in the maintenance system — how a webhook finds it (no session, so no tenant). */
  findWorkOrderByExternal(system: string, externalId: string): Promise<WorkOrder | null>;
  /** Newest first; with `assigneeUserId`, only that person's. */
  listWorkOrders(tenantId: string, filter?: { assigneeUserId?: string }): Promise<WorkOrder[]>;

  /** Active users of the tenant with the technician role. */
  listTechnicians(tenantId: string): Promise<Technician[]>;

  /** Points an incident at another work order (a follow-up job) — only if it still points at `fromOrderId`. */
  relinkIncidentWorkOrder(tenantId: string, incidentId: string, fromOrderId: string, toOrderId: string, at: string): Promise<void>;

  // ── Removing TEST data. Never anything else: each of these is limited, in the
  //    store itself, to incidents with a non-empty scope (simulated faults) and
  //    to work orders of those incidents held in one of `testSystems`. ──

  /**
   * Deletes simulated incidents (with their timeline and alarm links) and the
   * work orders raised for them in a test system (with their notes). A
   * simulated incident with a work order in any OTHER system is left alone.
   */
  deleteSimulatedIncidents(filter: SimulatedFilter, testSystems: readonly string[]): Promise<{ incidentIds: string[]; workOrders: RemovedWorkOrder[] }>;
  /** Deletes the completed / cancelled work orders of simulated incidents held in a test system, and unlinks them from their incident. */
  deleteFinishedTestWorkOrders(tenantId: string, testSystems: readonly string[]): Promise<RemovedWorkOrder[]>;
}

export class MemoryHandoffStore implements HandoffStore {
  incidents = new Map<string, IncidentRecord>();
  events: IncidentEvent[] = [];
  orders = new Map<string, WorkOrder>();
  technicians: Array<Technician & { tenantId: string }> = [];
  /** When set, every call fails — the database being unavailable. */
  failing = false;
  writes = 0;
  costWrites = 0;

  private check() {
    if (this.failing) throw new Error('store unavailable');
  }

  async listIncidents(tenantId: string, buildingId: string, scopes: string[]) {
    this.check();
    return [...this.incidents.values()]
      .filter((r) => r.tenantId === tenantId && r.buildingId === buildingId && scopes.includes(r.scope))
      .map((r) => structuredClone(r));
  }
  async getIncident(tenantId: string, id: string) {
    this.check();
    const hit = this.incidents.get(id);
    return hit && hit.tenantId === tenantId ? structuredClone(hit) : null;
  }
  async saveIncident({ record, basedOn }: IncidentChange) {
    this.check();
    const current = this.incidents.get(record.id);
    if (basedOn === null ? !!current : !current || current.updatedAt !== basedOn) return false;
    // The dollar estimate belongs to another feature: an update never overwrites it.
    this.incidents.set(record.id, structuredClone({ ...record, costEstimate: current ? current.costEstimate : record.costEstimate }));
    this.writes++;
    return true;
  }
  async setIncidentCost(tenantId: string, id: string, cost: Money, at: string) {
    this.check();
    const hit = this.incidents.get(id);
    if (!hit || hit.tenantId !== tenantId) return;
    hit.costEstimate = structuredClone(cost);
    hit.detail.costAt = at;
    this.costWrites++;
  }
  async addEvents(events: IncidentEvent[]) {
    this.check();
    for (const e of events) if (!this.events.some((x) => x.id === e.id)) this.events.push({ ...e });
  }
  async listEvents(tenantId: string, incidentId: string) {
    this.check();
    return this.events.filter((e) => e.tenantId === tenantId && e.incidentId === incidentId).sort((a, b) => a.at.localeCompare(b.at));
  }
  async insertWorkOrder(order: WorkOrder) {
    this.check();
    this.orders.set(order.id, structuredClone(order));
  }
  async saveWorkOrder(order: WorkOrder) {
    this.check();
    this.orders.set(order.id, structuredClone(order));
  }
  async getWorkOrder(tenantId: string, id: string) {
    this.check();
    const hit = this.orders.get(id);
    return hit && hit.tenantId === tenantId ? structuredClone(hit) : null;
  }
  async getWorkOrders(tenantId: string, ids: string[]) {
    this.check();
    return ids.map((id) => this.orders.get(id)).filter((o): o is WorkOrder => !!o && o.tenantId === tenantId).map((o) => structuredClone(o));
  }
  async findWorkOrderByExternal(system: string, externalId: string) {
    this.check();
    const hit = [...this.orders.values()].find((o) => o.externalSystem === system && o.externalId === externalId);
    return hit ? structuredClone(hit) : null;
  }
  async listWorkOrders(tenantId: string, filter: { assigneeUserId?: string } = {}) {
    this.check();
    return [...this.orders.values()]
      .filter((o) => o.tenantId === tenantId && (!filter.assigneeUserId || o.assignee?.userId === filter.assigneeUserId))
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
      .map((o) => structuredClone(o));
  }
  async listTechnicians(tenantId: string) {
    this.check();
    return this.technicians.filter((t) => t.tenantId === tenantId).map(({ id, name, email }) => ({ id, name, email }));
  }
  async relinkIncidentWorkOrder(tenantId: string, incidentId: string, fromOrderId: string, toOrderId: string, at: string) {
    this.check();
    const hit = this.incidents.get(incidentId);
    if (!hit || hit.tenantId !== tenantId || hit.workOrderId !== fromOrderId) return;
    hit.workOrderId = toOrderId;
    hit.updatedAt = at;
  }
  async deleteSimulatedIncidents(filter: SimulatedFilter, testSystems: readonly string[]) {
    this.check();
    const orders = [...this.orders.values()];
    const incidentIds: string[] = [];
    for (const r of this.incidents.values()) {
      if (r.tenantId !== filter.tenantId || r.scope === '') continue;
      const own = orders.filter((o) => o.incidentId === r.id);
      if (own.some((o) => !testSystems.includes(o.externalSystem))) continue;
      if ('scopes' in filter ? !filter.scopes.includes(r.scope) : r.updatedAt >= filter.updatedBefore || own.some((o) => o.updatedAt >= filter.updatedBefore)) continue;
      incidentIds.push(r.id);
    }
    const workOrders: RemovedWorkOrder[] = [];
    for (const o of orders) {
      if (!o.incidentId || !incidentIds.includes(o.incidentId) || o.tenantId !== filter.tenantId) continue;
      workOrders.push({ id: o.id, tenantId: o.tenantId, externalSystem: o.externalSystem, externalId: o.externalId });
      this.orders.delete(o.id);
    }
    for (const id of incidentIds) this.incidents.delete(id);
    this.events = this.events.filter((e) => !incidentIds.includes(e.incidentId));
    return { incidentIds, workOrders };
  }
  async deleteFinishedTestWorkOrders(tenantId: string, testSystems: readonly string[]) {
    this.check();
    const removed: RemovedWorkOrder[] = [];
    for (const o of [...this.orders.values()]) {
      const incident = o.incidentId ? this.incidents.get(o.incidentId) : undefined;
      if (o.tenantId !== tenantId || !testSystems.includes(o.externalSystem) || (o.status !== 'completed' && o.status !== 'cancelled')) continue;
      if (!incident || incident.tenantId !== tenantId || incident.scope === '') continue;
      removed.push({ id: o.id, tenantId, externalSystem: o.externalSystem, externalId: o.externalId });
      this.orders.delete(o.id);
      if (incident.workOrderId === o.id) incident.workOrderId = null;
    }
    return removed;
  }
}

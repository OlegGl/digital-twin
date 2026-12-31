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
}

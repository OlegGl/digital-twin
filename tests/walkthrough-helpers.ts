/**
 * The in-memory world of `incidents-helpers.ts`, wired the way the app wires it
 * since the walk-through fixes: the stand-in maintenance system is declared a
 * TEST system (so its orders can be cleared with simulated incidents), and the
 * maintenance connector can be swapped for another one.
 */
import type { BuildingConfig } from '@/lib/buildingSchema';
import { MemoryCostStore, createCostingService } from '@/lib/costing';
import { currentTenantId } from '@/lib/auth/tenantContext';
import { createIncidentService } from '@/lib/incidents/serviceCore';
import { MemoryHandoffStore } from '@/lib/incidents/store';
import type { IncidentRecord } from '@/lib/incidents/types';
import { createMockConnector, mockWebhookRequest } from '@/lib/maintenance/mock/connector';
import { MemoryMockStore, MOCK_SYSTEM, createMockMaintenance } from '@/lib/maintenance/mock/system';
import { createWorkOrderService } from '@/lib/maintenance/serviceCore';
import type { SimulationState } from '@/lib/monitoring/types';
import { DEMO_TENANT_ID, buildAuditEvent, type AuditEvent, type MaintenanceConnector, type NewAuditEvent, type Session, type WorkOrder } from '@/lib/platform/server';
import { TOKEN, sessionOf } from './incidents-helpers';
import { harness } from './service-harness';

export { TOKEN, sessionOf };

export interface WorldOptions {
  /** Replaces the stand-in's connector (given the real one to wrap). */
  connector?: (real: MaintenanceConnector) => MaintenanceConnector;
  /**
   * The organisation the building belongs to. When set, the building lookup and
   * the monitoring service answer only inside that tenant's scope
   * (`currentTenantId()`), as `getBuildingById` and `monitoring` do in the app.
   */
  ownerTenant?: string;
}

export function world2(building: BuildingConfig, options: WorldOptions = {}) {
  const h = harness(building);
  const store = new MemoryHandoffStore();
  store.technicians.push(
    { id: 'user-demo-technician', name: 'Demo technician', email: 'demo-technician@example.invalid', tenantId: DEMO_TENANT_ID },
    { id: 'user-other-technician', name: 'Other technician', email: 'other-technician@example.invalid', tenantId: DEMO_TENANT_ID },
  );
  const audits: AuditEvent[] = [];
  const audit = async (input: NewAuditEvent) => {
    const event = buildAuditEvent(input);
    audits.push(event);
    return event;
  };
  const clock = () => h.state.now;
  const mockStore = new MemoryMockStore();
  const mock = createMockMaintenance({ store: mockStore, now: clock });
  const real = createMockConnector(mock, () => TOKEN);
  const connector = options.connector ? options.connector(real) : real;
  const workOrders = createWorkOrderService({
    store,
    connector: (system) => (system === MOCK_SYSTEM ? connector : null),
    defaultSystem: MOCK_SYSTEM,
    testSystems: [MOCK_SYSTEM],
    removeExternalTestOrders: (system, tenantId, ids) => (system === MOCK_SYSTEM ? mock.remove(tenantId, ids) : Promise.resolve(0)),
    audit,
    now: clock,
    log: () => undefined,
  });
  mock.setNotify(async (update) => {
    await workOrders.webhook(MOCK_SYSTEM, mockWebhookRequest(update, TOKEN));
  });
  const owned = () => !options.ownerTenant || currentTenantId() === options.ownerTenant;
  const monitoring = {
    getAlerts: (...args: Parameters<typeof h.service.getAlerts>) => (owned() ? h.service.getAlerts(...args) : Promise.resolve(null)),
    peek: (...args: Parameters<typeof h.service.peek>) => (owned() ? h.service.peek(...args) : Promise.resolve(null)),
  };
  const costing = createCostingService({ store: new MemoryCostStore() });
  const incidents = createIncidentService({
    monitoring,
    getBuilding: async (id) => (owned() && id === building.id ? building : null),
    store,
    workOrders,
    audit,
    testSystems: [MOCK_SYSTEM],
    costBook: (tenantId, buildingId) => costing.book(tenantId, buildingId),
    log: () => undefined,
  });
  return {
    h, store, mock, mockStore, connector, workOrders, incidents, audits, monitoring,
    async list(simulation: SimulationState, now: number, session: Session = sessionOf('admin')) {
      h.state.now = now;
      const res = await incidents.list(session, building.id, { simulation, now });
      if (!res) throw new Error('building not found');
      return res;
    },
    ctx(simulation: SimulationState, now: number) {
      h.state.now = now;
      return { simulation, now };
    },
    at(now: number) {
      h.state.now = now;
    },
    order(id: string): WorkOrder {
      const hit = store.orders.get(id);
      if (!hit) throw new Error(`no work order ${id}`);
      return structuredClone(hit);
    },
    incident(id: string): IncidentRecord {
      const hit = store.incidents.get(id);
      if (!hit) throw new Error(`no incident ${id}`);
      return structuredClone(hit);
    },
    events(incidentId: string) {
      return store.events.filter((e) => e.incidentId === incidentId);
    },
  };
}

export type World2 = ReturnType<typeof world2>;

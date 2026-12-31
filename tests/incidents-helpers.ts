import type { BuildingConfig } from '@/lib/buildingSchema';
import { MemoryCostStore, createCostingService } from '@/lib/costing';
import { createIncidentService } from '@/lib/incidents/serviceCore';
import { MemoryHandoffStore } from '@/lib/incidents/store';
import { createMockConnector, mockWebhookRequest } from '@/lib/maintenance/mock/connector';
import { MemoryMockStore, MOCK_SYSTEM, createMockMaintenance } from '@/lib/maintenance/mock/system';
import { createWorkOrderService } from '@/lib/maintenance/serviceCore';
import type { SimulationState } from '@/lib/monitoring/types';
import { DEMO_TENANT_ID, buildAuditEvent, type AuditEvent, type NewAuditEvent, type Role, type Session } from '@/lib/platform/server';
import { harness } from './service-harness';

export const TOKEN = 'test-webhook-token';

export function sessionOf(role: Role, id = `user-demo-${role}`, tenantId = DEMO_TENANT_ID): Session {
  return {
    id: `session-${id}`,
    tenantId,
    tenantName: 'Demo',
    user: { id, name: `Demo ${role}`, email: `${id}@example.invalid`, role },
    expiresAt: '2099-01-01T00:00:00.000Z',
    demo: false,
  };
}

/** Monitoring + incidents + work orders + the mock maintenance system, all in memory, on one controllable clock. */
export function world(building: BuildingConfig) {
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
  const connector = createMockConnector(mock, () => TOKEN);
  const workOrders = createWorkOrderService({
    store,
    connector: (system) => (system === MOCK_SYSTEM ? connector : null),
    defaultSystem: MOCK_SYSTEM,
    audit,
    now: clock,
    log: () => undefined,
  });
  mock.setNotify(async (update) => {
    await workOrders.webhook(MOCK_SYSTEM, mockWebhookRequest(update, TOKEN));
  });
  const costing = createCostingService({ store: new MemoryCostStore() });
  const incidents = createIncidentService({
    monitoring: h.service,
    getBuilding: async (id) => (id === building.id ? building : null),
    store,
    workOrders,
    audit,
    costBook: (tenantId, buildingId) => costing.book(tenantId, buildingId),
    log: () => undefined,
  });
  return {
    h, store, mock, mockStore, connector, workOrders, incidents, audits,
    /** `GET /api/incidents` at a clock time, for a requester's simulation. */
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
  };
}

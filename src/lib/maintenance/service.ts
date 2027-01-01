/**
 * Work orders and the mock maintenance system wired to Postgres — used by the
 * API routes. SERVER ONLY. The logic is in `serviceCore.ts` and `mock/system.ts`.
 */
import type { MaintenanceConnector } from '@/lib/platform';
import { recordAudit } from '@/lib/platform/server';
import { ensureDemoTechnician, pgHandoffStore } from '@/lib/incidents/pgStore';
import { createMockConnector, mockWebhookRequest } from './mock/connector';
import { pgMockStore } from './mock/pgStore';
import { MOCK_SYSTEM, createMockMaintenance } from './mock/system';
import { CONNECTORS, DEFAULT_MAINTENANCE_SYSTEM } from './registry';
import { createWorkOrderService } from './serviceCore';

export const mockMaintenance = createMockMaintenance({ store: pgMockStore });
const mockConnector = createMockConnector(mockMaintenance);

/** The enabled connector for a system. A real system is one more line here (and one entry in `registry.ts`). */
export function connectorFor(system: string): MaintenanceConnector | null {
  if (system === MOCK_SYSTEM) return mockConnector;
  // if (system === 'generic-rest') return createGenericRestConnector(configFromIntegration);
  return null;
}

/** Systems whose work orders are test data — the only ones whose orders are ever cleared or purged. */
export const TEST_MAINTENANCE_SYSTEMS: readonly string[] = CONNECTORS.filter((c) => c.test).map((c) => c.system);

export const workOrders = createWorkOrderService({
  store: pgHandoffStore,
  testSystems: TEST_MAINTENANCE_SYSTEMS,
  removeExternalTestOrders: (system, tenantId, externalIds) => (system === MOCK_SYSTEM ? mockMaintenance.remove(tenantId, externalIds) : Promise.resolve(0)),
  connector: connectorFor,
  defaultSystem: DEFAULT_MAINTENANCE_SYSTEM,
  audit: recordAudit,
  prepareTechnicians: ensureDemoTechnician,
});

// The mock system reports every change the way a real one would: a signed
// request to the twin's webhook handler. It runs in this deployment, so the
// request is handed to the handler directly instead of crossing the network.
mockMaintenance.setNotify(async (update) => {
  const result = await workOrders.webhook(MOCK_SYSTEM, mockWebhookRequest(update));
  if (result.status === 401) throw new Error('the twin rejected the webhook');
});

/** Shared set-up for the integrations tests: an in-memory store and a registry over it. */
import { DEMO_TENANT_ID, tenantScope, type Integration } from '@/lib/platform';
import { createMemoryIntegrationStore } from '@/lib/integrations/memoryStore';
import { createIntegrationRegistry, type RegistryDeps } from '@/lib/integrations/registry';
import { westlake } from './helpers';

export const NOW = Date.UTC(2026, 4, 1, 12, 2, 20); // 12:02:20 — inside an open 5-minute bucket
export const demo = tenantScope({ tenantId: DEMO_TENANT_ID });
export const other = tenantScope({ tenantId: 'tenant-other' });
export const SENSOR = 'w22-res-f116-hvac-2'; // Aria L16 Corridor South, °F
export const SENSOR_2 = 'w22-res-f116-hvac-1';

export function setup(extra: Partial<RegistryDeps> = {}, seed: Integration[] = []) {
  const store = createMemoryIntegrationStore(seed);
  const clock = { now: NOW };
  let n = 0;
  const registry = createIntegrationRegistry({
    store,
    getBuilding: async (id) => (id === westlake.id ? westlake : null),
    now: () => clock.now,
    newId: () => `int-${++n}`,
    ...extra,
  });
  return { store, registry, clock };
}

export const iso = (t: number) => new Date(t).toISOString();

export function feedRow(id: string, over: Partial<Integration> = {}): Integration {
  return {
    id,
    tenantId: DEMO_TENANT_ID,
    buildingId: '2200-westlake',
    kind: 'public-feed',
    name: 'Weather',
    direction: 'read',
    status: 'pending',
    expectedCadenceSeconds: 600,
    lastReceivedAt: null,
    lastError: null,
    config: { source: 'weather' },
    secretRef: null,
    createdAt: iso(NOW),
    updatedAt: iso(NOW),
    ...over,
  };
}

/** A The Things Stack v3 uplink as the network server posts it. */
export function uplink(devEui: string, payload: Record<string, unknown>, at: number, extra: Record<string, unknown> = {}) {
  return {
    end_device_ids: { device_id: `dev-${devEui.slice(-4)}`, application_ids: { application_id: 'westlake' }, dev_eui: devEui, join_eui: '0000000000000000' },
    correlation_ids: ['as:up:01'],
    received_at: iso(at),
    uplink_message: {
      f_port: 1,
      f_cnt: 42,
      frm_payload: 'AQID',
      decoded_payload: payload,
      rx_metadata: [{ gateway_ids: { gateway_id: 'gw' }, rssi: -71, snr: 9.5 }],
      settings: { frequency: '868100000' },
      received_at: iso(at),
    },
    ...extra,
  };
}

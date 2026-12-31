/**
 * Permission enforcement on the integrations API, with a real session per
 * role (the session resolver is mocked — these tests do not rely on the
 * always-admin placeholder). The machine endpoints authenticate by token only.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { NextRequest } from 'next/server';
import type { Role, Session } from '@/lib/platform';

const state = vi.hoisted(() => ({
  session: null as unknown,
  audits: [] as Array<{ action: string; target: { type: string; id?: string | null }; detail?: Record<string, unknown> }>,
}));

vi.mock('@/lib/platform/server', async (original) => ({
  ...(await original<typeof import('@/lib/platform/server')>()),
  getSession: vi.fn(async () => state.session),
  recordAudit: vi.fn(async (event: (typeof state.audits)[number]) => {
    state.audits.push(event);
    return null;
  }),
}));

vi.mock('@/lib/integrations/service', async () => {
  const { createMemoryIntegrationStore } = await import('@/lib/integrations/memoryStore');
  const { createIntegrationRegistry } = await import('@/lib/integrations/registry');
  const { westlake } = await import('./helpers');
  const integrationStore = createMemoryIntegrationStore();
  const integrations = createIntegrationRegistry({ store: integrationStore, getBuilding: async (id) => (id === westlake.id ? westlake : null) });
  return { integrations, integrationStore };
});

import { GET as listRoute, POST as createRoute } from '@/app/api/integrations/route';
import { DELETE as deleteRoute, GET as getRoute, PATCH as patchRoute } from '@/app/api/integrations/[id]/route';
import { GET as pointsRoute, PUT as mapRoute } from '@/app/api/integrations/[id]/points/route';
import { DELETE as clearRoute, POST as simulateRoute } from '@/app/api/integrations/[id]/simulate/route';
import { POST as testRoute } from '@/app/api/integrations/[id]/test/route';
import { POST as tokenRoute } from '@/app/api/integrations/[id]/token/route';
import { POST as gatewayIngest } from '@/app/api/ingest/gateway/[integrationId]/route';
import { POST as lorawanIngest } from '@/app/api/ingest/lorawan/[integrationId]/route';
import { integrationStore } from '@/lib/integrations/service';
import type { MemoryIntegrationStore } from '@/lib/integrations/memoryStore';

const store = integrationStore as unknown as MemoryIntegrationStore;

function sessionFor(role: Role, tenantId = 'tenant-demo'): Session {
  return {
    id: `session-${role}`,
    tenantId,
    tenantName: 'Demo',
    user: { id: `user-${role}`, name: `Test ${role}`, email: `${role}@example.invalid`, role },
    expiresAt: new Date(Date.now() + 3_600_000).toISOString(),
    demo: false,
  };
}

const req = (method: string, body?: unknown, headers: Record<string, string> = {}) =>
  new Request('http://twin.test/api/x', {
    method,
    headers: { ...(body !== undefined ? { 'content-type': 'application/json' } : {}), ...headers },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  }) as unknown as NextRequest;
const ctx = (id: string) => ({ params: Promise.resolve({ id }) });

const LORA = { kind: 'lorawan-webhook', name: 'Leak sensors', buildingId: '2200-westlake' };

async function createAsAdmin(): Promise<{ id: string; token: string }> {
  state.session = sessionFor('admin');
  const res = await createRoute(req('POST', LORA));
  expect(res.status).toBe(201);
  const body = await res.json();
  return { id: body.integration.id, token: body.token };
}

/** Every session-guarded handler, as a call on integration `id`. */
const guarded: Array<[name: string, call: (id: string) => Promise<Response>]> = [
  ['GET /api/integrations', () => listRoute(req('GET'))],
  ['POST /api/integrations', () => createRoute(req('POST', { ...LORA, name: 'Should not exist' }))],
  ['GET /api/integrations/[id]', (id) => getRoute(req('GET'), ctx(id))],
  ['PATCH /api/integrations/[id]', (id) => patchRoute(req('PATCH', { enabled: false }), ctx(id))],
  ['DELETE /api/integrations/[id]', (id) => deleteRoute(req('DELETE'), ctx(id))],
  ['POST /api/integrations/[id]/token', (id) => tokenRoute(req('POST'), ctx(id))],
  ['POST /api/integrations/[id]/test', (id) => testRoute(req('POST'), ctx(id))],
  ['POST /api/integrations/[id]/simulate', (id) => simulateRoute(req('POST'), ctx(id))],
  ['DELETE /api/integrations/[id]/simulate', (id) => clearRoute(req('DELETE'), ctx(id))],
  ['GET /api/integrations/[id]/points', (id) => pointsRoute(req('GET'), ctx(id))],
  ['PUT /api/integrations/[id]/points', (id) => mapRoute(req('PUT', { pointKey: 'a:b', sensorId: 'w22-res-f116-hvac-2' }), ctx(id))],
];

beforeEach(() => {
  store.integrations.clear();
  store.points.clear();
  store.readings.length = 0;
  state.audits.length = 0;
  state.session = null;
});

describe('every integrations route requires integrations.manage', () => {
  it('no session → 401, and nothing changes', async () => {
    const { id } = await createAsAdmin();
    const before = JSON.stringify([...store.integrations.values()]);
    state.session = null;
    state.audits.length = 0;
    for (const [name, call] of guarded) {
      const res = await call(id);
      expect(res.status, name).toBe(401);
      expect(await res.json(), name).toMatchObject({ code: 'not-signed-in' });
    }
    expect(JSON.stringify([...store.integrations.values()])).toBe(before);
    expect(store.points.size).toBe(0);
    expect(state.audits).toEqual([]);
  });

  it.each(['manager', 'operator', 'technician', 'owner', 'viewer'] as const)('%s → 403, and nothing changes', async (role) => {
    const { id } = await createAsAdmin();
    const before = JSON.stringify([...store.integrations.values()]);
    state.session = sessionFor(role);
    state.audits.length = 0;
    for (const [name, call] of guarded) {
      const res = await call(id);
      expect(res.status, `${role} ${name}`).toBe(403);
      expect(await res.json()).toMatchObject({ code: 'permission-denied' });
    }
    expect(JSON.stringify([...store.integrations.values()])).toBe(before);
    expect(store.points.size).toBe(0);
    expect(state.audits).toEqual([]);
  });

  it('an administrator of another tenant gets 404 for this tenant\'s integration', async () => {
    const { id } = await createAsAdmin();
    state.session = sessionFor('admin', 'tenant-other');
    for (const [name, call] of guarded.slice(2)) expect((await call(id)).status, name).toBe(404);
    const list = await (await listRoute(req('GET'))).json();
    expect(list.integrations).toEqual([]);
  });
});

describe('as an administrator', () => {
  it('lists integrations and connector definitions without any secret', async () => {
    const { token } = await createAsAdmin();
    const res = await listRoute(req('GET'));
    expect(res.status).toBe(200);
    expect(res.headers.get('cache-control')).toBe('no-store');
    const text = await res.text();
    expect(text).not.toContain(token);
    expect(text).not.toContain('secretRef');
    expect(text).not.toContain('hash:v1');
    const body = JSON.parse(text);
    expect(body.integrations[0]).toMatchObject({ name: 'Leak sensors', hasSecret: true, status: 'pending' });
    expect(body.connectors.map((c: { kind: string }) => c.kind)).toEqual(['lorawan-webhook', 'edge-gateway', 'public-feed', 'utility', 'maintenance']);
  });

  it('the token appears only in the create and rotate responses', async () => {
    const { id, token } = await createAsAdmin();
    expect(token).toMatch(/^dti_/);
    expect(await (await getRoute(req('GET'), ctx(id))).text()).not.toContain(token);
    const rotated = await (await tokenRoute(req('POST'), ctx(id))).json();
    expect(rotated.token).toMatch(/^dti_/);
    expect(rotated.token).not.toBe(token);
    expect(rotated.integration).not.toHaveProperty('secretRef');
  });

  it('records an audit event for every change, never with a secret in it', async () => {
    const { id, token } = await createAsAdmin();
    await patchRoute(req('PATCH', { name: 'Garage leak sensors' }), ctx(id));
    await patchRoute(req('PATCH', { enabled: false }), ctx(id));
    await patchRoute(req('PATCH', { enabled: true }), ctx(id));
    await patchRoute(req('PATCH', { name: 'Garage leak sensors' }), ctx(id)); // no change → no event
    const rotated = await (await tokenRoute(req('POST'), ctx(id))).json();
    await testRoute(req('POST'), ctx(id));
    await simulateRoute(req('POST'), ctx(id));
    await mapRoute(req('PUT', { pointKey: 'A84041FFFF000002:temperature_c', sensorId: 'w22-res-f116-hvac-2', conversion: 'c-to-f' }), ctx(id));
    await mapRoute(req('PUT', { pointKey: 'A84041FFFF000002:temperature_c', sensorId: null }), ctx(id));
    await clearRoute(req('DELETE'), ctx(id));
    await deleteRoute(req('DELETE'), ctx(id));
    expect(state.audits.map((a) => a.action)).toEqual([
      'integration.create', 'integration.update', 'integration.disable', 'integration.enable', 'integration.rotate_token',
      'integration.test', 'integration.simulate_traffic', 'integration.map_point', 'integration.unmap_point',
      'integration.clear_test_data', 'integration.delete',
    ]);
    expect(state.audits.every((a) => a.target.type === 'integration' && a.target.id === id)).toBe(true);
    const text = JSON.stringify(state.audits);
    expect(text).not.toContain(token);
    expect(text).not.toContain(rotated.token);
    expect(text).not.toContain('hash:v1');
    expect(store.integrations.size).toBe(0);
  });

  it('invalid input is 400 with a readable message; an unknown integration is 404', async () => {
    await createAsAdmin();
    const bad = await createRoute(req('POST', { kind: 'lorawan-webhook', name: '' }));
    expect(bad.status).toBe(400);
    expect((await bad.json()).error).toMatch(/name/i);
    expect((await getRoute(req('GET'), ctx('nope'))).status).toBe(404);
    expect((await mapRoute(req('PUT', { sensorId: 'x' }), ctx('nope'))).status).toBe(400);
  });
});

describe('the machine endpoints authenticate by token, not by session', () => {
  const up = {
    end_device_ids: { device_id: 'room-1', dev_eui: '0004A30B001C0530' },
    uplink_message: { decoded_payload: { temperature: 21.5 }, received_at: new Date().toISOString() },
  };
  const ingestCtx = (integrationId: string) => ({ params: Promise.resolve({ integrationId }) });

  it('no session and a valid token → 200; an administrator\'s session without a token → 401', async () => {
    const { id, token } = await createAsAdmin();
    state.session = null;
    const ok = await lorawanIngest(req('POST', up, { authorization: `Bearer ${token}` }), ingestCtx(id));
    expect(ok.status).toBe(200);
    expect(await ok.json()).toMatchObject({ ok: true, accepted: 1, unmapped: 1 });

    state.session = sessionFor('admin');
    expect((await lorawanIngest(req('POST', up), ingestCtx(id))).status).toBe(401);
    expect((await lorawanIngest(req('POST', up, { authorization: 'Bearer dti_wrong' }), ingestCtx(id))).status).toBe(401);
  });

  it('a disabled integration → 403; the other kind\'s endpoint → 400', async () => {
    const { id, token } = await createAsAdmin();
    expect((await gatewayIngest(req('POST', { points: [{ name: 'a', value: 1, time: Date.now() }] }, { 'x-ingest-token': token }), ingestCtx(id))).status).toBe(400);
    await patchRoute(req('PATCH', { enabled: false }), ctx(id));
    state.session = null;
    expect((await lorawanIngest(req('POST', up, { authorization: `Bearer ${token}` }), ingestCtx(id))).status).toBe(403);
  });

  it('a rotated token replaces the old one at once', async () => {
    const { id, token } = await createAsAdmin();
    const { token: next } = await (await tokenRoute(req('POST'), ctx(id))).json();
    state.session = null;
    expect((await lorawanIngest(req('POST', up, { authorization: `Bearer ${token}` }), ingestCtx(id))).status).toBe(401);
    expect((await lorawanIngest(req('POST', up, { authorization: `Bearer ${next}` }), ingestCtx(id))).status).toBe(200);
  });
});

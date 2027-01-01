/**
 * Tenant isolation: a second organisation can never read or change the first
 * one's buildings, alerts, alert actions or real-sensor list, and the bundled
 * demo buildings belong to the demo tenant only.
 *
 * No database: the Neon client is a small fake that holds rows for two
 * tenants. It returns the rows of whichever tenant a statement is bound to —
 * and ALL rows (recording the statement as unscoped) when a statement on a
 * tenant table binds no tenant, so a missing filter shows up as a leak.
 * `tests/auth-tenant-db.test.ts` repeats the essentials against real Postgres.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';
import { runWithTenant } from '@/lib/auth/tenantContext';
import { installTestAuth, type TestAuth } from '@/lib/auth/testing';
import { DEMO_TENANT_ID } from '@/lib/platform';
import { westlake } from './helpers';

const ACME = 'tenant-acme';

const db = vi.hoisted(() => {
  const TENANTS = ['tenant-demo', 'tenant-acme'];
  const TENANT_TABLES = /\b(buildings|alerts|alert_actions|real_sensors)\b/;
  const building = (id: string, tenant_id: string, name: string) => ({
    id, tenant_id, name, address: '1 Test St', type: 'commercial', default_view: {}, created_at: '2026-01-01T00:00:00Z', updated_at: '2026-01-01T00:00:00Z',
  });
  const state = {
    buildings: [building('acme-hq', 'tenant-acme', 'Acme HQ'), building('demo-annex', 'tenant-demo', 'Demo Annex')],
    realSensors: [
      { sensor_id: 'acme-s1', building_id: 'acme-hq', tenant_id: 'tenant-acme' },
      { sensor_id: 'demo-s1', building_id: 'demo-annex', tenant_id: 'tenant-demo' },
    ],
    statements: [] as Array<{ text: string; params: unknown[]; tenant: string | null }>,
    unscoped: [] as string[],
  };

  function answer(text: string, params: unknown[]): unknown[] {
    const flat = text.replace(/\s+/g, ' ').trim();
    if (/^(CREATE|ALTER|DO)\b/i.test(flat) || !TENANT_TABLES.test(flat)) return [];
    const tenant = /tenant_id/.test(flat) ? ((params.find((p) => typeof p === 'string' && TENANTS.includes(p)) as string | undefined) ?? null) : null;
    state.statements.push({ text: flat, params, tenant });
    if (!tenant) state.unscoped.push(flat);
    const mine = <T extends { tenant_id: string }>(rows: T[]) => (tenant ? rows.filter((r) => r.tenant_id === tenant) : rows);
    // "is this id used by ANOTHER tenant?" (saveBuildingConfig)
    if (/FROM buildings WHERE id = \? AND tenant_id <> \?/.test(flat)) {
      return state.buildings.filter((b) => b.id === params[0] && b.tenant_id !== params[1]);
    }
    if (/^SELECT .* FROM buildings\b/.test(flat)) {
      const rows = mine(state.buildings);
      return /WHERE id = \?/.test(flat) ? rows.filter((b) => b.id === params[0]) : rows;
    }
    if (/FROM real_sensors\b/.test(flat) && /^SELECT/.test(flat)) {
      const rows = mine(state.realSensors);
      if (/WHERE sensor_id = \?/.test(flat)) return rows.filter((r) => r.sensor_id === params[0]);
      return rows.filter((r) => r.building_id === params[0]);
    }
    if (/^DELETE FROM buildings\b/.test(flat)) {
      state.buildings = state.buildings.filter((b) => !(b.id === params[0] && (!tenant || b.tenant_id === tenant)));
      return [];
    }
    return [];
  }

  const sql = Object.assign((strings: TemplateStringsArray, ...params: unknown[]) => Promise.resolve(answer(strings.join('?'), params)), {
    query: (text: string, params: unknown[] = []) => Promise.resolve(answer(text.replace(/\$\d+/g, '?'), params)),
    transaction: (queries: Promise<unknown>[]) => Promise.all(queries),
  });
  return { state, sql };
});

vi.mock('@/lib/db', () => ({ sql: db.sql, pool: { query: async () => ({ rows: [] }) } }));
vi.mock('@/lib/platform/db', async (original) => ({
  ...(await original<typeof import('@/lib/platform/db')>()),
  ensurePlatformSchema: async () => {},
  recordAudit: async () => null,
}));

let t: TestAuth;
const initialBuildings = [...db.state.buildings];
beforeEach(() => {
  t = installTestAuth();
  db.state.buildings = [...initialBuildings];
  db.state.statements.length = 0;
  db.state.unscoped.length = 0;
});
afterEach(() => {
  // No statement on a tenant table may ever go out without a tenant bound.
  expect(db.state.unscoped).toEqual([]);
  t.uninstall();
});

const asAcme = <T>(fn: () => T) => runWithTenant(ACME, fn);
const asDemo = <T>(fn: () => T) => runWithTenant(DEMO_TENANT_ID, fn);

describe('buildings', () => {
  it('each tenant lists only its own; the bundled demo buildings are the demo tenant\'s', async () => {
    const { listBuildings } = await import('@/lib/dbQueries');
    expect((await asAcme(() => listBuildings())).map((b) => b.id)).toEqual(['acme-hq']);
    expect((await asDemo(() => listBuildings())).map((b) => b.id).sort()).toEqual(['2200-westlake', 'demo-annex', 'newmark-tower']);
    // outside of a request the scope is the demo tenant — never "everything"
    expect((await listBuildings()).map((b) => b.id).sort()).toEqual(['2200-westlake', 'demo-annex', 'newmark-tower']);
    // an explicit scope wins over the ambient one
    expect((await asDemo(() => listBuildings({ tenantId: ACME }))).map((b) => b.id)).toEqual(['acme-hq']);
  });

  it("another tenant's building is 'not found', exactly like one that does not exist", async () => {
    const { getBuildingById } = await import('@/lib/dbQueries');
    expect(await asAcme(() => getBuildingById('acme-hq'))).toMatchObject({ id: 'acme-hq', name: 'Acme HQ' });
    expect(await asDemo(() => getBuildingById('acme-hq'))).toBeNull();
    expect(await asAcme(() => getBuildingById('demo-annex'))).toBeNull();
    expect(await asDemo(() => getBuildingById('demo-annex'))).toMatchObject({ id: 'demo-annex' });
    expect(await asDemo(() => getBuildingById('2200-westlake'))).toMatchObject({ id: '2200-westlake' });
    expect(await asAcme(() => getBuildingById('2200-westlake'))).toBeNull();
    expect(await asAcme(() => getBuildingById('no-such-building'))).toBeNull();
  });

  it('a tenant cannot overwrite or delete another tenant\'s building, nor take the id of a bundled one', async () => {
    const { saveBuildingConfig, deleteBuilding } = await import('@/lib/dbQueries');
    const config = (id: string) => ({ ...westlake, id, name: 'Hijack' });
    await expect(asAcme(() => saveBuildingConfig(config('demo-annex')))).rejects.toMatchObject({ status: 404 });
    await expect(asAcme(() => saveBuildingConfig(config('2200-westlake')))).rejects.toMatchObject({ status: 404 });
    await expect(asDemo(() => saveBuildingConfig(config('acme-hq')))).rejects.toMatchObject({ status: 404 });
    expect(db.state.statements.some((s) => /^(DELETE|INSERT)/.test(s.text))).toBe(false);

    await asAcme(() => deleteBuilding('demo-annex'));
    expect(db.state.buildings.map((b) => b.id)).toEqual(['acme-hq', 'demo-annex']);
    await asDemo(() => deleteBuilding('demo-annex'));
    expect(db.state.buildings.map((b) => b.id)).toEqual(['acme-hq']);

    // its own building: saved, stamped with its own tenant
    await asAcme(() => saveBuildingConfig(config('acme-hq')));
    const insert = db.state.statements.find((s) => /^INSERT INTO buildings/.test(s.text));
    expect(insert?.text).toMatch(/tenant_id\)/);
    expect(insert?.tenant).toBe(ACME);
    expect(db.state.statements.find((s) => /^DELETE FROM buildings/.test(s.text) && s.params[0] === 'acme-hq')?.tenant).toBe(ACME);
  });

  it('sensors are found only through a building of the caller\'s tenant', async () => {
    const { findSensorMetaById, findSensorTypeById } = await import('@/lib/dbQueries');
    const bundledSensor = westlake.floors.flatMap((f) => f.sensors)[0];
    expect(await asDemo(() => findSensorMetaById(bundledSensor.id))).toMatchObject({ type: bundledSensor.type });
    expect(await asAcme(() => findSensorMetaById(bundledSensor.id))).toBeNull();
    expect(await asAcme(() => findSensorTypeById(bundledSensor.id))).toBeNull();
    for (const s of db.state.statements) expect(s.text).toMatch(/JOIN buildings b ON b\.id = s\.building_id WHERE s\.id = \? AND b\.tenant_id = \?/);
  });
});

describe('through the API, signed in as a user of the second tenant', () => {
  const get = async (handler: (r: NextRequest, c: never) => Promise<Response>, url: string, tenantId: string, params?: Record<string, string>) =>
    handler(new NextRequest(`http://localhost${url}`, { headers: await t.headersFor('admin', tenantId) }), { params: Promise.resolve(params ?? {}) } as never);

  it('GET /api/buildings lists only that tenant\'s buildings', async () => {
    const { GET } = await import('@/app/api/buildings/route');
    expect(((await (await get(GET as never, '/api/buildings', ACME)).json()) as Array<{ id: string }>).map((b) => b.id)).toEqual(['acme-hq']);
    expect(((await (await get(GET as never, '/api/buildings', DEMO_TENANT_ID)).json()) as Array<{ id: string }>).map((b) => b.id).sort()).toEqual(['2200-westlake', 'demo-annex', 'newmark-tower']);
  });

  it("GET /api/buildings/[id] answers 404 for the first tenant's buildings, bundled or stored", async () => {
    const { GET } = await import('@/app/api/buildings/[id]/route');
    for (const id of ['demo-annex', '2200-westlake']) {
      expect((await get(GET as never, `/api/buildings/${id}`, ACME, { id })).status, id).toBe(404);
      expect((await get(GET as never, `/api/buildings/${id}`, DEMO_TENANT_ID, { id })).status, id).toBe(200);
    }
    expect((await get(GET as never, '/api/buildings/acme-hq', DEMO_TENANT_ID, { id: 'acme-hq' })).status).toBe(404);
  });

  it("alerts, early warnings, the model, real-world data and what-if of the first tenant's building answer 404", async () => {
    const q = '?buildingId=2200-westlake';
    const routes: Array<[string, () => Promise<unknown>]> = [
      [`/api/alerts${q}`, async () => (await import('@/app/api/alerts/route')).GET],
      [`/api/predictions${q}`, async () => (await import('@/app/api/predictions/route')).GET],
      [`/api/model${q}`, async () => (await import('@/app/api/model/route')).GET],
      [`/api/realworld${q}`, async () => (await import('@/app/api/realworld/route')).GET],
      [`/api/whatif/dependencies${q}`, async () => (await import('@/app/api/whatif/dependencies/route')).GET],
    ];
    for (const [url, load] of routes) {
      const res = await get((await load()) as never, url, ACME);
      expect(res.status, url).toBe(404);
    }
    const { POST } = await import('@/app/api/whatif/route');
    const res = await POST(new NextRequest('http://localhost/api/whatif', { method: 'POST', headers: await t.headersFor('admin', ACME), body: JSON.stringify({ buildingId: '2200-westlake' }) }));
    expect(res.status).toBe(404);
  });

  it("a PUT on the first tenant's building is refused and deletes nothing", async () => {
    const { PUT } = await import('@/app/api/buildings/[id]/route');
    const res = await (PUT as never as (r: NextRequest, c: unknown) => Promise<Response>)(
      new NextRequest('http://localhost/api/buildings/demo-annex', { method: 'PUT', headers: await t.headersFor('admin', ACME), body: JSON.stringify({ ...westlake, id: 'demo-annex' }) }),
      { params: Promise.resolve({ id: 'demo-annex' }) },
    );
    expect(res.status).toBe(404);
    expect(db.state.buildings.map((b) => b.id)).toEqual(['acme-hq', 'demo-annex']);
  });
});

describe('alerts, alert actions and the real-sensor list', () => {
  it('every statement of the alert registry is bound to the tenant of the request', async () => {
    const { pgStore } = await import('@/lib/monitoring/pgStore');
    const record = {
      id: 'a-1', buildingId: 'acme-hq', scope: '', sensorId: 's-1', faultType: 'water-leak', severity: 'critical', condition: 'active', workflow: 'new',
      startedAt: '2026-06-01T00:00:00Z', detectedAt: '2026-06-01T00:05:00Z', snapshot: {}, firstSeen: '2026-06-01T00:05:00Z', updatedAt: '2026-06-01T00:05:00Z',
    } as never;
    const action = { buildingId: 'acme-hq', scope: '', alertId: 'a-1', action: 'acknowledge', actor: 'Pat', workflow: 'acknowledged' } as never;
    await asAcme(async () => {
      await pgStore.load('acme-hq', ['']);
      await pgStore.saveRecords([record]);
      await pgStore.addAction(action).catch(() => undefined); // the fake returns no inserted row
      await pgStore.addActionUnlessActedSince!(action, '2026-06-01T00:00:00Z');
      await pgStore.purgeSimulated(new Date('2026-06-01T00:00:00Z'));
    });
    const statements = db.state.statements.filter((s) => /\b(alerts|alert_actions)\b/.test(s.text));
    // load 1 · saveRecords 1 · addAction 2 · addActionUnlessActedSince 1 (its follow-up runs only after an insert) · purge 2
    expect(statements).toHaveLength(7);
    for (const s of statements) expect(s.tenant, s.text.slice(0, 80)).toBe(ACME);
    // reads filter BOTH tables; writes stamp the tenant; an upsert never touches another tenant's row
    const load = statements[0].text;
    expect(load).toMatch(/FROM alerts WHERE building_id = \? AND tenant_id = \?/);
    expect(load).toMatch(/FROM alert_actions a WHERE a\.building_id = \? AND a\.tenant_id = \?/);
    expect(statements.find((s) => /^INSERT INTO alerts/.test(s.text))?.text).toMatch(/WHERE alerts\.tenant_id = EXCLUDED\.tenant_id/);
    for (const s of statements.filter((x) => /^(UPDATE|DELETE)/.test(x.text))) expect(s.text).toMatch(/tenant_id = \?/);

    // …and the same calls for the demo tenant are bound to the demo tenant
    db.state.statements.length = 0;
    await asDemo(() => pgStore.load('acme-hq', ['']));
    expect(db.state.statements.map((s) => s.tenant)).toEqual([DEMO_TENANT_ID]);
  });

  it("one tenant does not see which of another tenant's sensors are on real readings", async () => {
    const { isKnownRealSensor } = await import('@/lib/monitoring/seriesProvider');
    expect(await asAcme(() => isKnownRealSensor('acme-s1'))).toBe(true);
    expect(await asDemo(() => isKnownRealSensor('acme-s1'))).toBe(false);
    expect(await asAcme(() => isKnownRealSensor('demo-s1'))).toBe(false);
    expect(await asDemo(() => isKnownRealSensor('demo-s1'))).toBe(true);
  });

  it('the monitoring service keeps separate in-memory state per tenant', async () => {
    const { monitoring } = await import('@/lib/monitoring/service');
    // The demo tenant evaluates its bundled building (and caches the series for a few seconds)…
    const demo = await asDemo(() => monitoring.peek('2200-westlake', {}, Date.now()));
    expect(demo?.building.id).toBe('2200-westlake');
    // …and the same id asked for by the other tenant, right after, on the same instance, is not found.
    expect(await asAcme(() => monitoring.peek('2200-westlake', {}, Date.now()))).toBeNull();
    expect(await asAcme(() => monitoring.getAlerts('2200-westlake', {}, Date.now(), []))).toBeNull();
  });
});

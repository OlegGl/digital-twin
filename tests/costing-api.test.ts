/**
 * The /api/costs/* route handlers: permission per persona, tenant isolation,
 * audit on writes, the estimates each kind returns, and the fallback when the
 * stored cost book is unavailable.
 *
 * The session is mocked per test (sign-in is being built in parallel: nothing
 * here relies on a default session). The database is replaced by the
 * in-memory cost store and the monitoring service by the in-memory harness.
 */
import { NextRequest } from 'next/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { DAY0, HOUR, MIN, westlake } from './helpers';

const mocks = vi.hoisted(() => ({
  session: null as unknown,
  audits: [] as Array<Record<string, unknown>>,
  store: null as unknown,
  storeDown: false,
  monitoring: null as unknown,
}));

vi.mock('@/lib/platform/server', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/platform/server')>();
  return {
    ...actual,
    getSession: vi.fn(async () => mocks.session),
    recordAudit: vi.fn(async (event: Record<string, unknown>) => {
      mocks.audits.push(event);
      return null;
    }),
  };
});

vi.mock('@/lib/costing/pgStore', () => {
  const call = (method: string) => async (...args: unknown[]) => {
    if (mocks.storeDown) throw new Error('database unavailable');
    return (mocks.store as Record<string, (...a: unknown[]) => Promise<unknown>>)[method](...args);
  };
  return {
    ensureCostingSchema: async () => undefined,
    pgCostStore: {
      listTariffs: call('listTariffs'), listAssumptions: call('listAssumptions'), upsertTariff: call('upsertTariff'), upsertAssumption: call('upsertAssumption'),
    },
  };
});

vi.mock('@/lib/monitoring/service', () => ({
  monitoring: {
    getAlerts: (...args: unknown[]) => (mocks.monitoring as { getAlerts: (...a: unknown[]) => unknown }).getAlerts(...args),
    peek: (...args: unknown[]) => (mocks.monitoring as { peek: (...a: unknown[]) => unknown }).peek(...args),
  },
}));

const ENERGY_SOURCE = { name: 'City of Seattle', url: 'https://example.org', cadence: 'yearly' };
vi.mock('@/lib/realworld/sources', () => ({
  fetchWeather: async () => ({ status: 'unavailable', source: ENERGY_SOURCE, error: 'offline in tests' }),
  fetchEnergy: async () => ({
    status: 'ok', source: ENERGY_SOURCE, fetchedAt: new Date(0).toISOString(),
    data: { recordName: '2200 Westlake', floorAreaSqFt: 688000, records: [], years: [{ year: 2025, electricityKwh: 4456359, gasTherms: 159582, siteEui: 60.3, energyStarScore: 96, ghgTons: 923.61 }] },
  }),
}));

import { MemoryCostStore, type CostBook, type CostEstimate, type CostSummary, type Rate } from '@/lib/costing';
import { getScenario } from '@/lib/monitoring/scenarios';
import { SIM_COOKIE, type ScenarioId } from '@/lib/monitoring/types';
import { DEMO_TENANT_ID, type Role, type Session } from '@/lib/platform';
import * as assumptionsRoute from '@/app/api/costs/assumptions/route';
import * as bookRoute from '@/app/api/costs/book/route';
import * as estimateRoute from '@/app/api/costs/estimate/route';
import * as summaryRoute from '@/app/api/costs/summary/route';
import * as tariffsRoute from '@/app/api/costs/tariffs/route';
import { harness } from './service-harness';

const NOW = DAY0 + 21 * HOUR;
const B = westlake.id;

function sessionOf(role: Role, tenantId = DEMO_TENANT_ID): Session {
  return {
    id: `session-${role}`, tenantId, tenantName: 'Tenant', demo: false,
    user: { id: `user-${role}`, name: `The ${role}`, email: `${role}@example.invalid`, role },
    expiresAt: new Date(Date.UTC(2030, 0, 1)).toISOString(),
  };
}
const as = (role: Role | null, tenantId?: string) => {
  mocks.session = role ? sessionOf(role, tenantId) : null;
};

function simCookie(id: ScenarioId): string {
  const state = { [id]: { startedAt: NOW - getScenario(id).backdateMinutes * MIN, runId: 'test-run' } };
  return `${SIM_COOKIE}=${encodeURIComponent(JSON.stringify(state))}`;
}

function req(path: string, init: { method?: string; body?: unknown; cookie?: string } = {}): NextRequest {
  return new NextRequest(`http://localhost${path}`, {
    method: init.method ?? 'GET',
    headers: { 'content-type': 'application/json', ...(init.cookie ? { cookie: init.cookie } : {}) },
    ...(init.body !== undefined ? { body: JSON.stringify(init.body) } : {}),
  });
}

const edit = { key: 'labour.technician.hourly', value: 200, low: 150, high: 260 };

beforeEach(() => {
  vi.useFakeTimers({ now: NOW, toFake: ['Date'] });
  mocks.audits.length = 0;
  mocks.store = new MemoryCostStore();
  mocks.storeDown = false;
  const h = harness(westlake);
  h.state.now = NOW;
  mocks.monitoring = h.service;
  as(null);
});

describe('permissions per persona', () => {
  /** Every costing endpoint as one call. */
  const calls: Array<[name: string, write: boolean, run: () => Promise<Response>]> = [
    ['GET tariffs', false, () => tariffsRoute.GET(req('/api/costs/tariffs'))],
    ['PUT tariffs', true, () => tariffsRoute.PUT(req('/api/costs/tariffs', { method: 'PUT', body: { key: 'tariff.gas', value: 1.5, low: 1.4, high: 1.6 } }))],
    ['POST tariffs', true, () => tariffsRoute.POST(req('/api/costs/tariffs', { method: 'POST', body: { action: 'reset', key: 'tariff.gas' } }))],
    ['GET assumptions', false, () => assumptionsRoute.GET(req('/api/costs/assumptions'))],
    ['PUT assumptions', true, () => assumptionsRoute.PUT(req('/api/costs/assumptions', { method: 'PUT', body: edit }))],
    ['POST assumptions', true, () => assumptionsRoute.POST(req('/api/costs/assumptions', { method: 'POST', body: { action: 'reset', key: edit.key } }))],
    ['GET book', false, () => bookRoute.GET(req(`/api/costs/book?buildingId=${B}`))],
    ['POST estimate', false, () => estimateRoute.POST(req('/api/costs/estimate', { method: 'POST', body: { kind: 'whatif', buildingId: B } }))],
    ['GET summary', false, () => summaryRoute.GET(req(`/api/costs/summary?buildingId=${B}`))],
  ];

  it('signed out: 401 on every endpoint', async () => {
    as(null);
    for (const [name, , run] of calls) {
      const res = await run();
      expect(res.status, name).toBe(401);
      expect(await res.json()).toMatchObject({ code: 'not-signed-in' });
    }
  });

  it('technician and viewer: 403 on every endpoint — no dollar figure leaves the server', async () => {
    for (const role of ['technician', 'viewer'] as const) {
      as(role);
      for (const [name, , run] of calls) {
        const res = await run();
        expect(res.status, `${role} ${name}`).toBe(403);
        const body = await res.json();
        expect(body).toMatchObject({ code: 'permission-denied' });
        expect(JSON.stringify(body)).not.toMatch(/"(low|expected|high|value|rate)":/);
      }
    }
    expect(mocks.audits).toEqual([]);
    expect(await (mocks.store as MemoryCostStore).listAssumptions(DEMO_TENANT_ID)).toEqual([]);
  });

  it('property manager, operator and owner: read everything, edit nothing', async () => {
    for (const role of ['manager', 'operator', 'owner'] as const) {
      as(role);
      for (const [name, write, run] of calls) {
        const res = await run();
        expect(res.status, `${role} ${name}`).toBe(write ? 403 : 200);
      }
    }
    expect(mocks.audits).toEqual([]);
    expect(await (mocks.store as MemoryCostStore).listTariffs(DEMO_TENANT_ID)).toEqual([]);
  });

  it('administrator: reads and edits', async () => {
    as('admin');
    for (const [name, , run] of calls) expect((await run()).status, name).toBe(200);
  });
});

describe('tariffs and assumptions', () => {
  it('GET lists every rate with its range, origin, source and what it feeds', async () => {
    as('manager');
    const tariffs = (await (await tariffsRoute.GET(req('/api/costs/tariffs'))).json()).tariffs as Rate[];
    expect(tariffs.map((t) => t.key)).toEqual(['tariff.electricity.energy', 'tariff.electricity.demand', 'tariff.gas', 'tariff.water', 'tariff.sewer', 'tariff.carbon']);
    for (const t of tariffs) {
      expect(t).toMatchObject({ source: 'tariff', origin: 'generated', isDefault: true });
      expect(t.low).toBeLessThanOrEqual(t.value);
      expect(t.feeds.length).toBeGreaterThan(0);
      expect(t.reference).toBeTruthy();
    }
    const assumptions = (await (await assumptionsRoute.GET(req('/api/costs/assumptions'))).json()).assumptions as Rate[];
    expect(assumptions.length).toBeGreaterThan(40);
    expect(assumptions.every((a) => a.source === 'assumption')).toBe(true);
  });

  it('an administrator’s edit is stored, audited with before and after, and changes the book', async () => {
    as('admin');
    const res = await assumptionsRoute.PUT(req('/api/costs/assumptions', { method: 'PUT', body: edit }));
    expect(res.status).toBe(200);
    expect(res.headers.get('cache-control')).toBe('no-store');
    expect((await res.json()).rate).toMatchObject({ key: edit.key, value: 200, low: 150, high: 260, origin: 'configured', isDefault: false });
    expect(mocks.audits).toHaveLength(1);
    expect(mocks.audits[0]).toMatchObject({
      action: 'cost_assumption.update',
      target: { type: 'cost_assumption', id: `assumption:${DEMO_TENANT_ID}:${edit.key}` },
      detail: { key: edit.key, value: 200, low: 150, high: 260, origin: 'configured', before: { value: 135, low: 95, high: 185, origin: 'generated' } },
    });
    expect((mocks.audits[0].session as Session).user.role).toBe('admin');

    as('owner');
    const book = (await (await bookRoute.GET(req(`/api/costs/book?buildingId=${B}`))).json()) as CostBook;
    expect(book.rates[edit.key]).toMatchObject({ value: 200, origin: 'configured' });
    expect(book).toMatchObject({ tenantId: DEMO_TENANT_ID, buildingId: B, currency: 'USD' });
  });

  it('reset puts the default back and is audited', async () => {
    as('admin');
    await tariffsRoute.PUT(req('/api/costs/tariffs', { method: 'PUT', body: { key: 'tariff.gas', value: 2, low: 1.9, high: 2.1 } }));
    const res = await tariffsRoute.POST(req('/api/costs/tariffs', { method: 'POST', body: { action: 'reset', key: 'tariff.gas' } }));
    expect((await res.json()).rate).toMatchObject({ value: 1.45, origin: 'generated', isDefault: true });
    expect(mocks.audits.map((a) => a.action)).toEqual(['tariff.update', 'tariff.reset']);
  });

  it('bad requests are 400 / 404 and change nothing', async () => {
    as('admin');
    const put = (body: unknown) => assumptionsRoute.PUT(req('/api/costs/assumptions', { method: 'PUT', body }));
    expect((await put({ key: edit.key, value: 100, low: 120, high: 130 })).status).toBe(400);
    expect((await put({ key: edit.key })).status).toBe(400);
    expect((await put({ key: 'no.such', value: 1, low: 1, high: 1 })).status).toBe(404);
    expect((await put({ ...edit, tenantId: 'tenant-other' })).status).toBe(400);
    expect((await assumptionsRoute.PUT(new NextRequest('http://localhost/api/costs/assumptions', { method: 'PUT', body: 'not json' }))).status).toBe(400);
    expect((await assumptionsRoute.POST(req('/api/costs/assumptions', { method: 'POST', body: { key: edit.key } }))).status).toBe(400);
    expect((await tariffsRoute.POST(req('/api/costs/tariffs', { method: 'POST', body: { action: 'reset', key: edit.key } }))).status).toBe(404);
    expect(mocks.audits).toEqual([]);
    expect(await (mocks.store as MemoryCostStore).listAssumptions(DEMO_TENANT_ID)).toEqual([]);
  });

  it('tenant isolation: one tenant’s edit is invisible to another and cannot be aimed at it', async () => {
    as('admin', 'tenant-a');
    await assumptionsRoute.PUT(req('/api/costs/assumptions', { method: 'PUT', body: edit }));
    as('admin', 'tenant-b');
    const other = (await (await assumptionsRoute.GET(req('/api/costs/assumptions'))).json()).assumptions as Rate[];
    const labour = other.find((a) => a.key === edit.key)!;
    expect(labour).toMatchObject({ value: 135, origin: 'generated' });
    expect(labour.id).toBe(`assumption:tenant-b:${edit.key}`);
    // The tenant comes from the session, never from the request.
    await assumptionsRoute.PUT(req('/api/costs/assumptions', { method: 'PUT', body: { ...edit, value: 151 } }));
    const store = mocks.store as MemoryCostStore;
    expect((await store.listAssumptions('tenant-a')).map((a) => a.value)).toEqual([200]);
    expect((await store.listAssumptions('tenant-b')).map((a) => a.value)).toEqual([151]);
    as('manager', 'tenant-a');
    const mine = (await (await bookRoute.GET(req('/api/costs/book'))).json()) as CostBook;
    expect(mine.rates[edit.key].value).toBe(200);
    expect(mine.tenantId).toBe('tenant-a');
  });
});

describe('POST /api/costs/estimate', () => {
  const post = (body: unknown, cookie?: string) => estimateRoute.POST(req('/api/costs/estimate', { method: 'POST', body, cookie }));

  async function activeAlertId(id: ScenarioId): Promise<string> {
    const h = mocks.monitoring as ReturnType<typeof harness>['service'];
    const state = { [id]: { startedAt: NOW - getScenario(id).backdateMinutes * MIN, runId: 'test-run' } };
    const result = await h.getAlerts(B, state, NOW);
    return result!.response.alerts[0].id;
  }

  it('alert: the cost of the requester’s simulated fault, with its breakdown', async () => {
    as('manager');
    const alertId = await activeAlertId('water-leak');
    const res = await post({ kind: 'alert', buildingId: B, alertId }, simCookie('water-leak'));
    expect(res.status).toBe(200);
    const body = (await res.json()) as { buildingId: string; generatedAt: string; estimate: CostEstimate; degraded?: string };
    expect(body.buildingId).toBe(B);
    expect(body.degraded).toBeUndefined();
    const e = body.estimate;
    expect(e.kind).toBe('fault');
    expect(e.money.low).toBeLessThan(e.money.high);
    expect(e.lines.map((l) => l.id)).toEqual(['water', 'sewer', 'water-damage', 'labour']);
    expect(e.perHour!.expected).toBeGreaterThan(0);
    expect(e.money.basis).toContain(`tariff:${DEMO_TENANT_ID}:tariff.water`);
    expect(e.mark).toBe('generated');
    // Without the simulation cookie that alert does not exist for the requester.
    expect((await post({ kind: 'alert', buildingId: B, alertId })).status).toBe(404);
  });

  it('alert: an edited rate changes the estimate', async () => {
    const alertId = await activeAlertId('power-loss');
    const labourOf = async () => {
      as('manager');
      const e = (await (await post({ kind: 'alert', buildingId: B, alertId }, simCookie('power-loss'))).json()).estimate as CostEstimate;
      return e.lines.find((l) => l.group === 'labour')!;
    };
    const before = await labourOf();
    as('admin');
    await assumptionsRoute.PUT(req('/api/costs/assumptions', { method: 'PUT', body: edit }));
    const after = await labourOf();
    expect(before.rate.expected).toBe(135);
    expect(after.rate.expected).toBe(200);
    expect(after.rate.origin).toBe('configured');
    expect(after.amount.expected).toBeCloseTo(before.amount.expected * (200 / 135), 6);
  });

  it('incident: the member alerts together', async () => {
    as('operator');
    const alertId = await activeAlertId('gas-leak');
    const res = await post({ kind: 'incident', buildingId: B, alertIds: [alertId, 'missing'], incidentId: 'inc-1' }, simCookie('gas-leak'));
    expect(res.status).toBe(200);
    const e = (await res.json()).estimate as CostEstimate;
    expect(e.kind).toBe('incident');
    expect(e.money.expected).toBeGreaterThan(0);
    expect(e.notes.join(' ')).toMatch(/could not be found/);
  });

  it('whatif: scenario against baseline at the tariff table', async () => {
    as('owner');
    const res = await post({ kind: 'whatif', buildingId: B, changes: { weather: 'cold-snap', boilersOut: 4 }, hours: 24 });
    expect(res.status).toBe(200);
    const e = (await res.json()).estimate as CostEstimate;
    expect(e.kind).toBe('whatif');
    expect(e.hours).toBe(24);
    expect(e.lines.some((l) => l.id === 'gas')).toBe(true);
    expect(e.lines.some((l) => l.id.startsWith('unmet-heating-'))).toBe(true);
    expect(e.baselineCost!.expected).toBeGreaterThan(0);
  });

  it('prediction: 404 when the point has no early warning', async () => {
    as('manager');
    expect((await post({ kind: 'prediction', buildingId: B, sensorId: getScenario('water-leak').sensorId })).status).toBe(404);
  });

  it('bad requests', async () => {
    as('manager');
    expect((await post({ kind: 'alert', buildingId: B })).status).toBe(400);
    expect((await post({ kind: 'nope', buildingId: B })).status).toBe(400);
    expect((await post({ kind: 'whatif', buildingId: B, hours: 100000 })).status).toBe(400);
    expect((await post({ kind: 'whatif', buildingId: 'no-such-building' })).status).toBe(404);
    expect((await post({ kind: 'alert', buildingId: 'no-such-building', alertId: 'x' })).status).toBe(404);
    expect((await post({ kind: 'alert', buildingId: B, alertId: 'no-such-alert' })).status).toBe(404);
    expect((await estimateRoute.POST(new NextRequest('http://localhost/api/costs/estimate', { method: 'POST', body: '{' }))).status).toBe(400);
  });
});

describe('GET /api/costs/summary', () => {
  const get = (query: string, cookie?: string) => summaryRoute.GET(req(`/api/costs/summary?${query}`, { cookie }));

  it('sums the period’s faults, compares energy, and lists upside without a total', async () => {
    as('manager');
    const quiet = (await (await get(`buildingId=${B}&days=30`)).json()) as CostSummary;
    expect(quiet.faults).toMatchObject({ count: 0, active: 0 });
    expect(quiet.energy!.reportedYear).toBe(2025);
    expect(quiet.energy!.actual.cost!.expected).toBeGreaterThan(0);
    expect(quiet.emissions.carbonCost).toBeNull();
    expect(quiet.upside).toHaveLength(3);

    const res = await get(`buildingId=${B}&days=7`, simCookie('water-leak'));
    expect(res.status).toBe(200);
    const s = (await res.json()) as CostSummary;
    expect(s.days).toBe(7);
    expect(s.faults).toMatchObject({ count: 1, active: 1 });
    expect(s.faults.money.expected).toBeGreaterThan(0);
    expect(s.faults.perDay.expected).toBeGreaterThan(0);
    expect(s.faults.items[0]).toMatchObject({ faultType: 'water-leak', accruing: true });
    expect(s.avoided.count).toBe(0);
    expect(s.energy!.days).toBe(7);
  });

  it('validates its parameters', async () => {
    as('manager');
    expect((await get('days=30')).status).toBe(400);
    expect((await get(`buildingId=${B}&days=0`)).status).toBe(400);
    expect((await get(`buildingId=${B}&days=abc`)).status).toBe(400);
    expect((await get(`buildingId=${B}&days=9999`)).status).toBe(400);
    expect((await get('buildingId=no-such-building')).status).toBe(404);
  });
});

describe('database unavailable', () => {
  it('reads fall back to the built-in defaults and say so; estimates still work; writes fail honestly', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const error = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    mocks.storeDown = true;
    as('admin');
    const tariffs = await (await tariffsRoute.GET(req('/api/costs/tariffs'))).json();
    expect(tariffs.degraded).toMatch(/built-in demo defaults are used/);
    expect((tariffs.tariffs as Rate[]).find((t) => t.key === 'tariff.gas')).toMatchObject({ value: 1.45, origin: 'generated' });
    const book = (await (await bookRoute.GET(req(`/api/costs/book?buildingId=${B}`))).json()) as CostBook;
    expect(book.degraded).toBeTruthy();
    expect(Object.keys(book.rates).length).toBeGreaterThan(50);

    const est = await estimateRoute.POST(req('/api/costs/estimate', { method: 'POST', body: { kind: 'whatif', buildingId: B, changes: { weather: 'cold-snap' } } }));
    expect(est.status).toBe(200);
    const body = await est.json();
    expect(body.degraded).toBeTruthy();
    expect((body.estimate as CostEstimate).money.expected).toBeGreaterThan(0);

    const summary = await summaryRoute.GET(req(`/api/costs/summary?buildingId=${B}`));
    expect(summary.status).toBe(200);
    expect(((await summary.json()) as CostSummary).degraded).toBeTruthy();

    const put = await assumptionsRoute.PUT(req('/api/costs/assumptions', { method: 'PUT', body: edit }));
    expect(put.status).toBe(500);
    expect(await put.json()).toEqual({ error: 'The request could not be completed' }); // no internals leaked
    expect(mocks.audits).toEqual([]);
    warn.mockRestore();
    error.mockRestore();
  });
});

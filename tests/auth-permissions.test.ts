/**
 * Permission enforcement on every guarded route, per persona: the three demo
 * personas (Admin, Property manager, Technician) plus a viewer — and nobody
 * signed in. The handlers are called directly, so this is the route's own
 * check (`guarded` / `requirePermission`), not the request gate in front of it.
 *
 * No database: identity runs on the in-memory store; the Neon client and the
 * monitoring service are replaced by fakes, because a request that passes the
 * permission check goes on to do its work.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';
import { installTestAuth, type TestAuth } from '@/lib/auth/testing';
import { can, type Action, type Role } from '@/lib/platform';
import { westlake } from './helpers';

const fakes = vi.hoisted(() => {
  const audit: Array<Record<string, unknown>> = [];
  const run = async () => [] as unknown[];
  const sql = Object.assign((..._args: unknown[]) => run(), {
    query: (..._args: unknown[]) => run(),
    transaction: async (queries: Promise<unknown>[]) => Promise.all(queries),
  });
  return { audit, sql };
});

vi.mock('@/lib/db', () => ({ sql: fakes.sql, pool: { query: async () => ({ rows: [] }) } }));
vi.mock('@/lib/platform/db', async (original) => ({
  ...(await original<typeof import('@/lib/platform/db')>()),
  ensurePlatformSchema: async () => {},
  recordAudit: async (event: Record<string, unknown>) => {
    fakes.audit.push(event);
    return null;
  },
}));
vi.mock('@/lib/monitoring/service', () => ({
  monitoring: {
    peek: async () => null,
    getAlerts: async () => null,
    applyAction: async (request: { alertId: string }) => ({ status: 'ok', alert: { id: request.alertId } }),
  },
}));

const PERSONAS: Role[] = ['admin', 'manager', 'technician', 'viewer'];

let t: TestAuth;
beforeEach(() => {
  t = installTestAuth();
  fakes.audit.length = 0;
});
afterEach(() => t.uninstall());

type Handler = (request: NextRequest, ctx: { params: Promise<{ id: string }> }) => Promise<Response>;

interface Guarded {
  name: string;
  action: Action;
  method: string;
  url: string;
  /** A body the handler accepts as far as the permission check is concerned. */
  body?: unknown;
  load: () => Promise<Handler>;
}

const ctx = { params: Promise.resolve({ id: 'target-1' }) };
const h = (fn: unknown) => fn as Handler;

const ROUTES: Guarded[] = [
  // alerts.act
  {
    name: 'POST /api/alerts/actions', action: 'alerts.act', method: 'POST', url: '/api/alerts/actions',
    body: { buildingId: '2200-westlake', alertId: 'a-1', action: 'acknowledge', actor: 'Someone' },
    load: async () => h((await import('@/app/api/alerts/actions/route')).POST),
  },
  // buildings.edit
  { name: 'POST /api/buildings', action: 'buildings.edit', method: 'POST', url: '/api/buildings', body: {}, load: async () => h((await import('@/app/api/buildings/route')).POST) },
  { name: 'PUT /api/buildings/[id]', action: 'buildings.edit', method: 'PUT', url: '/api/buildings/target-1', body: {}, load: async () => h((await import('@/app/api/buildings/[id]/route')).PUT) },
  { name: 'DELETE /api/buildings/[id]', action: 'buildings.edit', method: 'DELETE', url: '/api/buildings/target-1', load: async () => h((await import('@/app/api/buildings/[id]/route')).DELETE) },
  // simulator.run
  { name: 'POST /api/simulator', action: 'simulator.run', method: 'POST', url: '/api/simulator', body: { simulation: {} }, load: async () => h((await import('@/app/api/simulator/route')).POST) },
  // whatif.run
  { name: 'POST /api/whatif', action: 'whatif.run', method: 'POST', url: '/api/whatif', body: { changes: {} }, load: async () => h((await import('@/app/api/whatif/route')).POST) },
  { name: 'GET /api/whatif/dependencies', action: 'whatif.run', method: 'GET', url: '/api/whatif/dependencies', load: async () => h((await import('@/app/api/whatif/dependencies/route')).GET) },
  // users.manage
  { name: 'GET /api/users', action: 'users.manage', method: 'GET', url: '/api/users', load: async () => h((await import('@/app/api/users/route')).GET) },
  { name: 'POST /api/users', action: 'users.manage', method: 'POST', url: '/api/users', body: {}, load: async () => h((await import('@/app/api/users/route')).POST) },
  { name: 'PATCH /api/users/[id]', action: 'users.manage', method: 'PATCH', url: '/api/users/target-1', body: {}, load: async () => h((await import('@/app/api/users/[id]/route')).PATCH) },
  { name: 'POST /api/users/[id]', action: 'users.manage', method: 'POST', url: '/api/users/target-1', body: { action: 'revoke-sessions' }, load: async () => h((await import('@/app/api/users/[id]/route')).POST) },
  // audit.view
  { name: 'GET /api/audit', action: 'audit.view', method: 'GET', url: '/api/audit', load: async () => h((await import('@/app/api/audit/route')).GET) },
  // view — every signed-in role
  { name: 'GET /api/buildings', action: 'view', method: 'GET', url: '/api/buildings', load: async () => h((await import('@/app/api/buildings/route')).GET) },
  { name: 'GET /api/buildings/[id]', action: 'view', method: 'GET', url: '/api/buildings/target-1', load: async () => h((await import('@/app/api/buildings/[id]/route')).GET) },
  { name: 'GET /api/alerts', action: 'view', method: 'GET', url: '/api/alerts', load: async () => h((await import('@/app/api/alerts/route')).GET) },
  { name: 'GET /api/telemetry', action: 'view', method: 'GET', url: '/api/telemetry', load: async () => h((await import('@/app/api/telemetry/route')).GET) },
  { name: 'GET /api/predictions', action: 'view', method: 'GET', url: '/api/predictions', load: async () => h((await import('@/app/api/predictions/route')).GET) },
  { name: 'GET /api/predictions/expected', action: 'view', method: 'GET', url: '/api/predictions/expected', load: async () => h((await import('@/app/api/predictions/expected/route')).GET) },
  { name: 'GET /api/model', action: 'view', method: 'GET', url: '/api/model', load: async () => h((await import('@/app/api/model/route')).GET) },
  { name: 'GET /api/realworld', action: 'view', method: 'GET', url: '/api/realworld', load: async () => h((await import('@/app/api/realworld/route')).GET) },
  { name: 'GET /api/ingest/status', action: 'view', method: 'GET', url: '/api/ingest/status', load: async () => h((await import('@/app/api/ingest/status/route')).GET) },
];

async function call(route: Guarded, headers: Record<string, string>): Promise<Response> {
  const handler = await route.load();
  const init = { method: route.method, headers, ...(route.body !== undefined ? { body: JSON.stringify(route.body) } : {}) };
  return handler(new NextRequest(`http://localhost${route.url}`, init), ctx);
}

describe('what each persona is expected to hold (the matrix in docs/PLATFORM.md)', () => {
  it.each([
    ['alerts.act', ['admin', 'manager', 'technician']],
    ['buildings.edit', ['admin']],
    ['simulator.run', ['admin']],
    ['whatif.run', ['admin', 'manager']],
    ['users.manage', ['admin']],
    ['audit.view', ['admin', 'manager']],
    ['view', ['admin', 'manager', 'technician', 'viewer']],
  ] as Array<[Action, Role[]]>)('%s → %j', (action, allowed) => {
    expect(PERSONAS.filter((role) => can(role, action))).toEqual(allowed);
    expect(ROUTES.some((r) => r.action === action)).toBe(true);
  });
});

describe.each(ROUTES)('$name needs $action', (route) => {
  it('answers 401 to a caller who is not signed in', async () => {
    const res = await call(route, { 'Content-Type': 'application/json' });
    expect(res.status).toBe(401);
    expect(await res.json()).toMatchObject({ code: 'not-signed-in' });
  });

  it('answers 401 to a session that was signed out', async () => {
    const { token } = await t.signInAs('admin');
    await t.service.signOut(token);
    const res = await call(route, { 'Content-Type': 'application/json', cookie: `dt_session=${token}` });
    expect(res.status).toBe(401);
  });

  it.each(PERSONAS)('%s', async (role) => {
    const res = await call(route, await t.headersFor(role));
    if (can(role, route.action)) {
      // Past the permission check: whatever the handler then answers, it is not "who are you" or "not allowed".
      expect([401, 403], `${role} should be allowed`).not.toContain(res.status);
    } else {
      expect(res.status, `${role} should be refused`).toBe(403);
      expect(await res.json()).toEqual({ error: 'You do not have permission to do this', code: 'permission-denied' });
    }
  });
});

describe('a refused request changes nothing and is not carried out', () => {
  it('the technician cannot save a building: 403, no statement reaches the database, nothing audited', async () => {
    const query = vi.spyOn(fakes.sql, 'query');
    const transaction = vi.spyOn(fakes.sql, 'transaction');
    const { PUT } = await import('@/app/api/buildings/[id]/route');
    const res = await h(PUT)(
      new NextRequest(`http://localhost/api/buildings/${westlake.id}`, { method: 'PUT', headers: await t.headersFor('technician'), body: JSON.stringify(westlake) }),
      { params: Promise.resolve({ id: westlake.id }) },
    );
    expect(res.status).toBe(403);
    expect(query).not.toHaveBeenCalled();
    expect(transaction).not.toHaveBeenCalled();
    expect(fakes.audit).toEqual([]);
  });

  it('the viewer cannot acknowledge an alert', async () => {
    const { POST } = await import('@/app/api/alerts/actions/route');
    const res = await POST(new NextRequest('http://localhost/api/alerts/actions', {
      method: 'POST', headers: await t.headersFor('viewer'),
      body: JSON.stringify({ buildingId: '2200-westlake', alertId: 'a-1', action: 'acknowledge', actor: 'Viewer' }),
    }));
    expect(res.status).toBe(403);
    expect(fakes.audit).toEqual([]);
  });
});

describe('guarded routes write the audit trail', () => {
  it('alert actions: who really did it, whatever name was typed', async () => {
    const { POST } = await import('@/app/api/alerts/actions/route');
    for (const [action, note] of [['acknowledge', undefined], ['note', 'Checked the valve'], ['resolve', 'Valve replaced']] as const) {
      const res = await POST(new NextRequest('http://localhost/api/alerts/actions', {
        method: 'POST', headers: await t.headersFor('technician'),
        body: JSON.stringify({ buildingId: '2200-westlake', alertId: 'a-1', action, actor: 'Typed Name', ...(note ? { note } : {}) }),
      }));
      expect(res.status).toBe(200);
    }
    expect(fakes.audit.map((e) => e.action)).toEqual(['alert.acknowledge', 'alert.note', 'alert.resolve']);
    expect(fakes.audit[2]).toMatchObject({
      session: { user: { id: 'user-demo-technician', role: 'technician' } },
      target: { type: 'alert', id: 'a-1' },
      buildingId: '2200-westlake',
      detail: { enteredName: 'Typed Name', note: 'Valve replaced' },
    });
  });

  it('building create, update and delete', async () => {
    const headers = await t.headersFor('admin');
    const { POST } = await import('@/app/api/buildings/route');
    const { PUT, DELETE } = await import('@/app/api/buildings/[id]/route');
    const params = { params: Promise.resolve({ id: westlake.id }) };
    const url = `http://localhost/api/buildings/${westlake.id}`;
    expect((await POST(new NextRequest('http://localhost/api/buildings', { method: 'POST', headers, body: JSON.stringify(westlake) }))).status).toBe(201);
    expect((await h(PUT)(new NextRequest(url, { method: 'PUT', headers, body: JSON.stringify(westlake) }), params)).status).toBe(200);
    expect((await h(DELETE)(new NextRequest(url, { method: 'DELETE', headers }), params)).status).toBe(200);
    expect(fakes.audit.map((e) => [e.action, (e.target as { id: string }).id, e.buildingId])).toEqual([
      ['building.create', westlake.id, westlake.id],
      ['building.update', westlake.id, westlake.id],
      ['building.delete', westlake.id, westlake.id],
    ]);
    for (const e of fakes.audit) expect(e.session).toMatchObject({ user: { id: 'user-demo-admin' } });
  });

  it('simulator start and stop (through the auth service)', async () => {
    const { POST } = await import('@/app/api/simulator/route');
    const post = async (simulation: unknown) =>
      (await POST(new NextRequest('http://localhost/api/simulator', { method: 'POST', headers: await t.headersFor('admin'), body: JSON.stringify({ simulation }) }))).json();
    expect(await post({ 'water-leak': { startedAt: 1000, runId: 'run-1' } })).toEqual({ started: ['run-1'], stopped: [] });
    expect(await post({ 'water-leak': { startedAt: 1000, endedAt: 2000, runId: 'run-1' } })).toEqual({ started: [], stopped: ['run-1'] });
    expect(t.audit.filter((e) => e.action.startsWith('simulator.')).map((e) => [e.action, e.targetId, e.actorUserId])).toEqual([
      ['simulator.start', 'run-1', 'user-demo-admin'],
      ['simulator.stop', 'run-1', 'user-demo-admin'],
    ]);
  });
});

describe('the fault simulator is for roles that may run it', () => {
  const cookieWith = (base: Record<string, string>, simulation: unknown, history = '') => ({
    ...base,
    cookie: `${base.cookie}; dt_sim=${encodeURIComponent(JSON.stringify(simulation))}${history ? `; dt_sim_hist=${history}` : ''}`,
  });
  const simulation = { 'water-leak': { startedAt: 1_700_000_000_000, runId: 'run-9' } };

  async function seenBy(role: Role) {
    const { requestSimulation } = await import('@/lib/auth/simulation');
    const { guarded } = await import('@/lib/auth/route');
    const probe = guarded('view', async (request: NextRequest) => Response.json(await requestSimulation(request)));
    const res = await probe(new NextRequest('http://localhost/api/alerts', { headers: cookieWith(await t.headersFor(role), simulation, 'run-9,run-old') }));
    return res.json();
  }

  it("a technician's own simulator cookie is ignored; an administrator's is applied", async () => {
    expect(await seenBy('technician')).toEqual({ simulation: {}, history: [] });
    expect(await seenBy('manager')).toEqual({ simulation: {}, history: [] });
    expect(await seenBy('admin')).toEqual({ simulation, history: ['run-9', 'run-old'] });
  });

  it('once someone allowed has started that run, the other roles see it too (and only it)', async () => {
    const admin = (await t.signInAs('admin')).session;
    await t.service.registerSimulation(admin, [{ runId: 'run-9', scenarioId: 'water-leak', buildingId: '2200-westlake', startedBy: null, endedAt: null }]);
    expect(await seenBy('technician')).toEqual({ simulation, history: ['run-9'] });
    expect(await seenBy('viewer')).toEqual({ simulation, history: ['run-9'] });
  });

  it("a run registered in one organisation is not honoured in another", async () => {
    const admin = (await t.signInAs('admin')).session;
    await t.service.registerSimulation(admin, [{ runId: 'run-9', scenarioId: 'water-leak', buildingId: '2200-westlake', startedBy: null, endedAt: null }]);
    const { filterSimulation } = await import('@/lib/auth/simulation');
    const outsider = (await t.signInAs('technician', 'tenant-acme')).session;
    expect(await filterSimulation(outsider, { simulation, history: ['run-9'] })).toEqual({ simulation: {}, history: [] });
  });
});

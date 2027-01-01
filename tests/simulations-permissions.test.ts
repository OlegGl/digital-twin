/**
 * Permission enforcement on every simulation route, per persona — in the style
 * of tests/auth-permissions.test.ts: the handlers are called directly, so this
 * is the route's own check (`guarded('whatif.run', …)`).
 *
 * No database: identity runs on the in-memory store, the Neon client is a fake
 * that fails the test if it is ever called, and the simulations are on the
 * in-memory store.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';
import { installTestAuth, type TestAuth } from '@/lib/auth/testing';
import { can, type Action, type Role } from '@/lib/platform';
import { BUILDING_ID, FROM_NOW_48H } from './simulations-helpers';
import { installRouteWorld, type RouteWorld } from './simulations-route-world';

const fakes = vi.hoisted(() => {
  const calls: unknown[][] = [];
  const run = async (...args: unknown[]) => {
    calls.push(args);
    return [] as unknown[];
  };
  const sql = Object.assign((...args: unknown[]) => run(...args), {
    query: (...args: unknown[]) => run(...args),
    transaction: async (queries: Promise<unknown>[]) => Promise.all(queries),
  });
  return { calls, sql };
});

vi.mock('@/lib/db', () => ({ sql: fakes.sql, pool: { query: async () => ({ rows: [] }) } }));
vi.mock('@/lib/platform/db', async (original) => ({
  ...(await original<typeof import('@/lib/platform/db')>()),
  ensurePlatformSchema: async () => {},
  recordAudit: async () => null,
}));

const PERSONAS: Role[] = ['admin', 'manager', 'technician', 'viewer'];
const ACTION: Action = 'whatif.run';

let t: TestAuth;
let world: RouteWorld;
beforeEach(() => {
  t = installTestAuth();
  world = installRouteWorld();
  fakes.calls.length = 0;
});
afterEach(() => {
  t.uninstall();
  world.uninstall();
});

type Handler = (request: NextRequest, ctx: { params: Promise<{ id: string; runId: string }> }) => Promise<Response>;
const h = (fn: unknown) => fn as Handler;
const ctx = { params: Promise.resolve({ id: 'target-1', runId: 'run-1' }) };

interface Guarded {
  name: string;
  method: string;
  url: string;
  body?: unknown;
  load: () => Promise<Handler>;
}

const ROUTES: Guarded[] = [
  { name: 'GET /api/simulations', method: 'GET', url: `/api/simulations?buildingId=${BUILDING_ID}`, load: async () => h((await import('@/app/api/simulations/route')).GET) },
  {
    name: 'POST /api/simulations', method: 'POST', url: '/api/simulations', body: { buildingId: BUILDING_ID, name: 'Anything', window: FROM_NOW_48H, items: [] },
    load: async () => h((await import('@/app/api/simulations/route')).POST),
  },
  { name: 'GET /api/simulations/catalog', method: 'GET', url: `/api/simulations/catalog?buildingId=${BUILDING_ID}`, load: async () => h((await import('@/app/api/simulations/catalog/route')).GET) },
  {
    name: 'POST /api/simulations/restore-starters', method: 'POST', url: '/api/simulations/restore-starters', body: { buildingId: BUILDING_ID },
    load: async () => h((await import('@/app/api/simulations/restore-starters/route')).POST),
  },
  { name: 'GET /api/simulations/[id]', method: 'GET', url: '/api/simulations/target-1', load: async () => h((await import('@/app/api/simulations/[id]/route')).GET) },
  {
    name: 'PUT /api/simulations/[id]', method: 'PUT', url: '/api/simulations/target-1', body: { name: 'Anything', window: FROM_NOW_48H, items: [] },
    load: async () => h((await import('@/app/api/simulations/[id]/route')).PUT),
  },
  { name: 'DELETE /api/simulations/[id]', method: 'DELETE', url: '/api/simulations/target-1', load: async () => h((await import('@/app/api/simulations/[id]/route')).DELETE) },
  { name: 'POST /api/simulations/[id]/duplicate', method: 'POST', url: '/api/simulations/target-1/duplicate', load: async () => h((await import('@/app/api/simulations/[id]/duplicate/route')).POST) },
  { name: 'GET /api/simulations/[id]/runs', method: 'GET', url: '/api/simulations/target-1/runs', load: async () => h((await import('@/app/api/simulations/[id]/runs/route')).GET) },
  { name: 'POST /api/simulations/[id]/runs', method: 'POST', url: '/api/simulations/target-1/runs', load: async () => h((await import('@/app/api/simulations/[id]/runs/route')).POST) },
  { name: 'GET /api/simulations/[id]/runs/[runId]', method: 'GET', url: '/api/simulations/target-1/runs/run-1', load: async () => h((await import('@/app/api/simulations/[id]/runs/[runId]/route')).GET) },
  {
    name: 'GET /api/simulations/[id]/runs/[runId]/export', method: 'GET', url: '/api/simulations/target-1/runs/run-1/export?format=csv',
    load: async () => h((await import('@/app/api/simulations/[id]/runs/[runId]/export/route')).GET),
  },
];

async function call(route: Guarded, headers: Record<string, string>): Promise<Response> {
  const handler = await route.load();
  const init = { method: route.method, headers, ...(route.body !== undefined ? { body: JSON.stringify(route.body) } : {}) };
  return handler(new NextRequest(`http://localhost${route.url}`, init), ctx);
}

describe('who may use simulations (the matrix in docs/PLATFORM.md: no new permission)', () => {
  it('whatif.run is held by the admin and the property manager, and nobody else', () => {
    expect(PERSONAS.filter((role) => can(role, ACTION))).toEqual(['admin', 'manager']);
  });

  it('every route file under /api/simulations is covered here, method by method', async () => {
    const { readdirSync, readFileSync, statSync } = await import('node:fs');
    const path = await import('node:path');
    const root = path.resolve(__dirname, '..', 'src', 'app', 'api', 'simulations');
    const found: string[] = [];
    const walk = (dir: string) => {
      for (const entry of readdirSync(dir)) {
        const full = path.join(dir, entry);
        if (statSync(full).isDirectory()) walk(full);
        else if (entry === 'route.ts') {
          const url = `/api/simulations${path.relative(root, dir) ? `/${path.relative(root, dir).split(path.sep).join('/')}` : ''}`;
          const source = readFileSync(full, 'utf8');
          for (const m of source.matchAll(/export const (GET|POST|PUT|PATCH|DELETE) = (\w+)\('([\w.]+)'/g)) {
            expect(m[2], `${url} ${m[1]} is exported through guarded()`).toBe('guarded');
            expect(m[3], `${url} ${m[1]} needs whatif.run`).toBe(ACTION);
            found.push(`${m[1]} ${url}`);
          }
          // No handler is exported any other way.
          expect(source.match(/export (async )?function (GET|POST|PUT|PATCH|DELETE)/)).toBeNull();
          expect((source.match(/export const (GET|POST|PUT|PATCH|DELETE) =/g) ?? []).length).toBe([...source.matchAll(/export const (GET|POST|PUT|PATCH|DELETE) = guarded\(/g)].length);
        }
      }
    };
    walk(root);
    expect(found.sort()).toEqual(ROUTES.map((r) => r.name).sort());
  });
});

describe.each(ROUTES)('$name needs whatif.run', (route) => {
  it('answers 401 to a caller who is not signed in', async () => {
    const res = await call(route, { 'Content-Type': 'application/json' });
    expect(res.status).toBe(401);
    expect(await res.json()).toMatchObject({ code: 'not-signed-in' });
    expect(world.store.writes).toBe(0);
  });

  it('answers 401 to a session that was signed out', async () => {
    const { token } = await t.signInAs('admin');
    await t.service.signOut(token);
    const res = await call(route, { 'Content-Type': 'application/json', cookie: `dt_session=${token}` });
    expect(res.status).toBe(401);
    expect(world.store.writes).toBe(0);
  });

  it.each(PERSONAS)('%s', async (role) => {
    const res = await call(route, await t.headersFor(role));
    if (can(role, ACTION)) {
      // Past the permission check: the handler did its work (or found nothing with that id).
      expect([200, 201, 404]).toContain(res.status);
      expect(res.headers.get('Cache-Control')).toBe('no-store');
    } else {
      expect(res.status).toBe(403);
      expect(await res.json()).toMatchObject({ code: 'permission-denied' });
      // Refused before anything was read or written.
      expect(world.store.writes).toBe(0);
      expect(world.store.simulations.size).toBe(0);
    }
  });
});

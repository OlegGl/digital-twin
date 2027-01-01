/**
 * Walk-through finding 9 — the tenant scope of the incident, work order, cost
 * and fault-focus routes, with two organisations and real sessions.
 *
 * The building, its alarms, the incident raised from them and the work order
 * belong to organisation A (the demo tenant). The building lookup and the
 * monitoring service here answer only inside the owner's scope
 * (`currentTenantId()`), as `getBuildingById` and `monitoring` do in the app —
 * so these tests fail unless every route runs its work inside
 * `runWithSession(session, …)`.
 *
 * Also: the simulator cookie of a role without `simulator.run` is not taken at
 * its word by these routes (`filterSimulation`), as for /api/alerts.
 */
import { NextRequest } from 'next/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { installTestAuth, type TestAuth } from '@/lib/auth/testing';
import { serializeSimulation, startScenario } from '@/lib/monitoring/scenarios';
import type { SimulationState } from '@/lib/monitoring/types';
import type { Role } from '@/lib/platform';
import { westlake } from './helpers';
import { tenantWorld as w } from './walkthrough-tenant-world';

vi.mock('@/lib/incidents/service', async () => ({ incidents: (await import('./walkthrough-tenant-world')).tenantWorld.incidents }));
vi.mock('@/lib/maintenance/service', async () => {
  const { tenantWorld } = await import('./walkthrough-tenant-world');
  return { workOrders: tenantWorld.workOrders, mockMaintenance: tenantWorld.mock, TEST_MAINTENANCE_SYSTEMS: ['mock'] };
});
vi.mock('@/lib/monitoring/service', async () => ({ monitoring: (await import('./walkthrough-tenant-world')).tenantWorld.monitoring }));
vi.mock('@/lib/costing/pgStore', async () => {
  const { MemoryCostStore } = await import('@/lib/costing');
  const store = new MemoryCostStore();
  return { ensureCostingSchema: async () => undefined, pgCostStore: store };
});
const SOURCE = { name: 'City of Seattle', url: 'https://example.org', cadence: 'yearly' };
vi.mock('@/lib/realworld/sources', () => ({
  fetchWeather: async () => ({ status: 'unavailable', source: SOURCE, error: 'offline in tests' }),
  fetchEnergy: async () => ({ status: 'unavailable', source: SOURCE, error: 'offline in tests' }),
}));

import * as estimateRoute from '@/app/api/costs/estimate/route';
import * as summaryRoute from '@/app/api/costs/summary/route';
import * as focusRoute from '@/app/api/fault-focus/context/route';
import * as incidentsRoute from '@/app/api/incidents/route';
import * as incidentRoute from '@/app/api/incidents/[id]/route';
import * as dispatchRoute from '@/app/api/incidents/[id]/dispatch/route';
import * as mockListRoute from '@/app/api/maintenance/mock/workorders/route';
import * as mockOrderRoute from '@/app/api/maintenance/mock/workorders/[id]/route';
import * as simulatorRoute from '@/app/api/simulator/route';
import * as ordersRoute from '@/app/api/workorders/route';
import * as orderRoute from '@/app/api/workorders/[id]/route';

const B = westlake.id;
const OTHER = 'tenant-other';
let t: TestAuth;
let sim: SimulationState = {};

const params = <T extends object>(p: T) => ({ params: Promise.resolve(p) });

/** A request carrying the role's session AND the simulator cookie (the other organisation sends the very same one). */
async function req(role: Role, tenantId: string | undefined, path: string, init: { method?: string; body?: unknown; simulation?: SimulationState } = {}): Promise<NextRequest> {
  const headers = await t.headersFor(role, tenantId);
  return new NextRequest(`http://localhost${path}`, {
    method: init.method ?? 'GET',
    headers: { ...headers, cookie: `${headers.cookie}; dt_sim=${serializeSimulation(init.simulation ?? sim)}` },
    ...(init.body !== undefined ? { body: JSON.stringify(init.body) } : {}),
  });
}

/** Organisation A: a simulated fault → an incident → a work order for the demo technician. */
async function incidentOfA(): Promise<{ id: string; orderId: string; externalId: string; alertIds: string[] }> {
  const list = await (await incidentsRoute.GET(await req('admin', undefined, `/api/incidents?buildingId=${B}`))).json();
  expect(list.incidents).toHaveLength(1);
  const id = list.incidents[0].id as string;
  const res = await dispatchRoute.POST(
    await req('admin', undefined, `/api/incidents/${id}/dispatch`, { method: 'POST', body: { title: 'Restore power', description: 'Panel is dark', priority: 'high', assigneeUserId: 'user-demo-technician' } }),
    params({ id }),
  );
  expect(res.status).toBe(201);
  const { incident } = await res.json();
  return { id, orderId: incident.workOrderId, externalId: incident.workOrder.externalId, alertIds: incident.alertIds };
}

beforeEach(() => {
  t = installTestAuth({ startAt: Date.now() });
  w.store.incidents.clear();
  w.store.orders.clear();
  w.store.events.length = 0;
  w.h.state.now = Date.now();
  sim = startScenario({}, 'power-loss', Date.now());
});
afterEach(() => {
  t.uninstall();
  vi.unstubAllGlobals();
});

describe('organisation B cannot read what belongs to organisation A', () => {
  it('the incident: not in the list, not by id, not to be changed or dispatched', async () => {
    const a = await incidentOfA();
    // A reads its own.
    expect((await incidentRoute.GET(await req('admin', undefined, `/api/incidents/${a.id}`), params({ id: a.id }))).status).toBe(200);

    const list = await incidentsRoute.GET(await req('admin', OTHER, `/api/incidents?buildingId=${B}`));
    expect(list.status).toBe(404); // the building is not theirs
    expect((await incidentRoute.GET(await req('admin', OTHER, `/api/incidents/${a.id}?buildingId=${B}`), params({ id: a.id }))).status).toBe(404);
    expect((await incidentRoute.PATCH(await req('admin', OTHER, `/api/incidents/${a.id}`, { method: 'PATCH', body: { status: 'closed' } }), params({ id: a.id }))).status).toBe(404);
    const again = await dispatchRoute.POST(
      await req('admin', OTHER, `/api/incidents/${a.id}/dispatch`, { method: 'POST', body: { title: 'x', description: '', priority: 'low', assigneeUserId: 'user-demo-technician' } }),
      params({ id: a.id }),
    );
    expect(again.status).toBe(404);
    // Nothing of B's was created from A's alarms, and A's incident is as it was.
    expect([...w.store.incidents.values()].map((r) => r.tenantId)).toEqual(['tenant-demo']);
    expect(w.incident(a.id)).toMatchObject({ status: 'dispatched', workOrderId: a.orderId });
  });

  it('the work order: not in any list, not by id, not to be acted on — in the twin or in the stand-in maintenance system', async () => {
    const a = await incidentOfA();
    expect((await (await ordersRoute.GET(await req('admin', undefined, '/api/workorders'))).json()).workOrders).toHaveLength(1);

    expect((await (await ordersRoute.GET(await req('admin', OTHER, '/api/workorders'))).json()).workOrders).toEqual([]);
    expect((await orderRoute.GET(await req('admin', OTHER, `/api/workorders/${a.orderId}`), params({ id: a.orderId }))).status).toBe(404);
    expect((await orderRoute.POST(await req('admin', OTHER, `/api/workorders/${a.orderId}`, { method: 'POST', body: { type: 'complete' } }), params({ id: a.orderId }))).status).toBe(404);
    expect((await (await mockListRoute.GET(await req('admin', OTHER, '/api/maintenance/mock/workorders'))).json()).workOrders).toEqual([]);
    expect((await mockOrderRoute.GET(await req('admin', OTHER, `/api/maintenance/mock/workorders/${a.externalId}`), params({ id: a.externalId }))).status).toBe(404);
    const act = await mockOrderRoute.POST(await req('admin', OTHER, `/api/maintenance/mock/workorders/${a.externalId}`, { method: 'POST', body: { type: 'status', status: 'cancelled' } }), params({ id: a.externalId }));
    expect(act.status).toBe(404);
    // B's "clear completed test jobs" and "reset all" reach nothing of A's.
    expect(await (await mockListRoute.DELETE(await req('admin', OTHER, '/api/maintenance/mock/workorders?finished=1', { method: 'DELETE' }))).json()).toEqual({ removed: 0 });
    expect(await (await simulatorRoute.DELETE(await req('admin', OTHER, '/api/simulator', { method: 'DELETE' }))).json()).toEqual({ incidents: 0, workOrders: 0 });
    expect(w.order(a.orderId).status).toBe('requested');
    expect(w.store.incidents.has(a.id)).toBe(true);
    expect((await w.mock.get(a.externalId))!.status).toBe('requested');
  });

  it('the cost summary and the estimates', async () => {
    const a = await incidentOfA();
    const mine = await summaryRoute.GET(await req('admin', undefined, `/api/costs/summary?buildingId=${B}`));
    expect(mine.status).toBe(200);
    expect((await mine.json()).buildingId).toBe(B);
    const estimate = { kind: 'incident', buildingId: B, alertIds: a.alertIds, incidentId: a.id };
    expect((await estimateRoute.POST(await req('admin', undefined, '/api/costs/estimate', { method: 'POST', body: estimate }))).status).toBe(200);

    expect((await summaryRoute.GET(await req('admin', OTHER, `/api/costs/summary?buildingId=${B}`))).status).toBe(404);
    expect((await estimateRoute.POST(await req('admin', OTHER, '/api/costs/estimate', { method: 'POST', body: estimate }))).status).toBe(404);
    expect((await estimateRoute.POST(await req('admin', OTHER, '/api/costs/estimate', { method: 'POST', body: { kind: 'alert', buildingId: B, alertId: a.alertIds[0] } }))).status).toBe(404);
    expect((await estimateRoute.POST(await req('admin', OTHER, '/api/costs/estimate', { method: 'POST', body: { kind: 'prediction', buildingId: B, sensorId: 'w22-rtl-f301-elec-2' } }))).status).toBe(404);
  });

  it('the fault-focus context (the incident, its work order and the cost beside a problem in the 3D view)', async () => {
    const a = await incidentOfA();
    // The route asks the incident and cost services over HTTP with the reader's own cookies: hand those requests to the handlers.
    vi.stubGlobal('fetch', async (input: string | URL, init: RequestInit = {}) => {
      const url = new URL(String(input));
      const request = new NextRequest(url, { method: init.method ?? 'GET', headers: init.headers as HeadersInit, ...(init.body ? { body: init.body as string } : {}) });
      const one = url.pathname.match(/^\/api\/incidents\/([^/]+)$/);
      if (one) return incidentRoute.GET(request, params({ id: decodeURIComponent(one[1]) }));
      if (url.pathname === '/api/incidents') return incidentsRoute.GET(request);
      if (url.pathname === '/api/costs/estimate') return estimateRoute.POST(request);
      return new Response('not found', { status: 404 });
    });

    for (const query of [`incidentId=${a.id}`, `alertId=${encodeURIComponent(a.alertIds[0])}`]) {
      const mine = await (await focusRoute.GET(await req('admin', undefined, `/api/fault-focus/context?buildingId=${B}&${query}`))).json();
      expect(mine.incident).toMatchObject({ id: a.id });
      expect(mine.incident.workOrder).toBeTruthy();
      expect(mine.cost).not.toBeNull();

      const theirs = await focusRoute.GET(await req('admin', OTHER, `/api/fault-focus/context?buildingId=${B}&${query}`));
      expect(theirs.status).toBe(200);
      expect(await theirs.json()).toEqual({ incident: null, incidentsAvailable: false, cost: null });
    }
  });
});

describe('the simulator cookie of a role that may not run the simulator', () => {
  it('is applied only for runs somebody with the permission registered', async () => {
    const a = await incidentOfA();
    // The technician's browser carries the cookie, but nobody registered the run: no simulated incident for them.
    let mine = await (await incidentsRoute.GET(await req('technician', undefined, `/api/incidents?buildingId=${B}`))).json();
    expect(mine.incidents).toEqual([]);
    expect((await incidentRoute.GET(await req('technician', undefined, `/api/incidents/${a.id}`), params({ id: a.id }))).status).toBe(404);
    expect((await summaryRoute.GET(await req('manager', undefined, `/api/costs/summary?buildingId=${B}`))).status).toBe(200);
    const unregistered = await (await estimateRoute.POST(await req('manager', undefined, '/api/costs/estimate', { method: 'POST', body: { kind: 'alert', buildingId: B, alertId: a.alertIds[0] } }))).json();
    expect(unregistered.error).toBeTruthy(); // the simulated alarm does not exist for them

    // An administrator starts the fault in the simulator (which registers the run).
    expect((await simulatorRoute.POST(await req('admin', undefined, '/api/simulator', { method: 'POST', body: { simulation: sim } }))).status).toBe(200);
    mine = await (await incidentsRoute.GET(await req('technician', undefined, `/api/incidents?buildingId=${B}`))).json();
    expect(mine.incidents.map((i: { id: string }) => i.id)).toEqual([a.id]);
    expect((await estimateRoute.POST(await req('manager', undefined, '/api/costs/estimate', { method: 'POST', body: { kind: 'alert', buildingId: B, alertId: a.alertIds[0] } }))).status).toBe(200);
    // The technician's job list is their own either way (the job was sent to them).
    expect((await (await ordersRoute.GET(await req('technician', undefined, '/api/workorders'))).json()).workOrders.map((o: { id: string }) => o.id)).toEqual([a.orderId]);
  });
});

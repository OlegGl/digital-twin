/**
 * The route handlers: every one asks for the session and checks the permission,
 * per persona. `getSession` is mocked (never the always-admin placeholder), and
 * the services run on the in-memory stores.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';
import { serializeSimulation, startScenario } from '@/lib/monitoring/scenarios';
import type { SimulationState } from '@/lib/monitoring/types';
import type { Session } from '@/lib/platform';
import { mockWebhookRequest } from '@/lib/maintenance/mock/connector';
import { toUpdate } from '@/lib/maintenance/mock/system';
import { TOKEN, sessionOf } from './incidents-helpers';
import { routeWorld as w } from './incidents-route-world';

const current: { session: Session | null } = { session: null };

vi.mock('@/lib/platform/server', async (original) => ({
  ...(await original<typeof import('@/lib/platform/server')>()),
  getSession: vi.fn(async () => current.session),
  recordAudit: vi.fn(async () => null),
}));
vi.mock('@/lib/incidents/service', async () => ({ incidents: (await import('./incidents-route-world')).routeWorld.incidents }));
vi.mock('@/lib/maintenance/service', async () => {
  const { routeWorld } = await import('./incidents-route-world');
  return { workOrders: routeWorld.workOrders, mockMaintenance: routeWorld.mock };
});

import * as incidentsRoute from '@/app/api/incidents/route';
import * as incidentRoute from '@/app/api/incidents/[id]/route';
import * as dispatchRoute from '@/app/api/incidents/[id]/dispatch/route';
import * as ordersRoute from '@/app/api/workorders/route';
import * as assigneesRoute from '@/app/api/workorders/assignees/route';
import * as orderRoute from '@/app/api/workorders/[id]/route';
import * as webhookRoute from '@/app/api/workorders/webhook/[system]/route';
import * as mockListRoute from '@/app/api/maintenance/mock/workorders/route';
import * as mockOrderRoute from '@/app/api/maintenance/mock/workorders/[id]/route';

const B = '2200-westlake';
let sim: SimulationState = {};

function req(path: string, init: { method?: string; body?: unknown } = {}): NextRequest {
  return new NextRequest(`http://localhost${path}`, {
    method: init.method ?? 'GET',
    headers: { cookie: `dt_sim=${serializeSimulation(sim)}`, 'content-type': 'application/json' },
    ...(init.body !== undefined ? { body: JSON.stringify(init.body) } : {}),
  });
}
const as = (role: Session['user']['role'] | null, id?: string) => (current.session = role ? sessionOf(role, id) : null);
const params = <T extends object>(p: T) => ({ params: Promise.resolve(p) });
const dispatchBody = { title: 'Restore power', description: 'Azur house panel is dark', priority: 'high', assigneeUserId: 'user-demo-technician' };

async function incidentId(): Promise<string> {
  as('admin');
  const res = await incidentsRoute.GET(req(`/api/incidents?buildingId=${B}`));
  const body = await res.json();
  expect(body.incidents).toHaveLength(1);
  return body.incidents[0].id;
}

beforeEach(() => {
  w.store.incidents.clear();
  w.store.orders.clear();
  w.store.events.length = 0;
  w.h.state.now = Date.now();
  sim = startScenario({}, 'power-loss', Date.now());
});

describe('GET /api/incidents and /api/incidents/[id]', () => {
  it('401 without a session, 400 without a building, 404 for an unknown one', async () => {
    as(null);
    expect((await incidentsRoute.GET(req(`/api/incidents?buildingId=${B}`))).status).toBe(401);
    expect((await incidentRoute.GET(req('/api/incidents/x'), params({ id: 'x' }))).status).toBe(401);
    as('viewer');
    expect((await incidentsRoute.GET(req('/api/incidents'))).status).toBe(400);
    expect((await incidentsRoute.GET(req('/api/incidents?buildingId=nope'))).status).toBe(404);
    expect((await incidentRoute.GET(req('/api/incidents/inc-nope'), params({ id: 'inc-nope' }))).status).toBe(404);
  });

  it('the list and the detail carry what the 3D fault view needs', async () => {
    const id = await incidentId();
    as('technician');
    const list = await (await incidentsRoute.GET(req(`/api/incidents?buildingId=${B}`))).json();
    expect(Object.keys(list).sort()).toEqual(['buildingId', 'generatedAt', 'incidents', 'openCount']);
    const res = await incidentRoute.GET(req(`/api/incidents/${id}`), params({ id }));
    expect(res.status).toBe(200);
    expect(res.headers.get('cache-control')).toBe('no-store');
    const { incident } = await res.json();
    expect(incident).toMatchObject({
      id, buildingId: B, status: 'open', simulated: true, primaryAlertId: incident.alertIds[0],
      affectedSensorIds: ['w22-rtl-f301-elec-2'], systemTypes: ['ELECTRICAL'],
      affectedStructures: [{ id: 'azur' }], affectedFloors: [{ id: 'w22-f301', structureId: 'azur' }], workOrder: null,
    });
    expect(incident.alerts[0]).toMatchObject({ sensorId: 'w22-rtl-f301-elec-2', isPrimary: true, listed: true, condition: 'active', equipmentId: 'w22-elec-azur-r1' });
    expect(incident.probableCause).toMatchObject({ sensorId: 'w22-rtl-f301-elec-2', equipmentId: 'w22-elec-azur-r1', equipmentName: 'Azur Main Distribution' });
    // The panel the alarm points at, then what it feeds with no other feed drawn.
    expect(incident.affectedEquipmentIds[0]).toBe('w22-elec-azur-r1');
    expect(incident.equipment.map((e: { role: string; dependency?: string }) => [e.role, e.dependency])).toEqual([['source', undefined], ['dependent', 'hard'], ['dependent', 'hard']]);
    expect('costEstimate' in incident).toBe(false); // a technician sees no dollars
  });
});

describe('changing an incident', () => {
  it('PATCH: admin and manager yes; technician and viewer 403; nobody 401; nonsense 400', async () => {
    const id = await incidentId();
    const patch = (body: unknown) => incidentRoute.PATCH(req(`/api/incidents/${id}`, { method: 'PATCH', body }), params({ id }));
    as(null);
    expect((await patch({ note: 'x' })).status).toBe(401);
    for (const role of ['technician', 'viewer', 'owner'] as const) {
      as(role);
      expect((await patch({ status: 'investigating' })).status).toBe(403);
    }
    as('manager');
    expect((await patch({})).status).toBe(400);
    expect((await patch({ status: 'nonsense' })).status).toBe(400);
    const ok = await patch({ status: 'investigating', note: 'Looking into it' });
    expect(ok.status).toBe(200);
    expect((await ok.json()).incident.status).toBe('investigating');
    as('admin');
    expect((await patch({ status: 'in_progress' })).status).toBe(409);
  });

  it('POST dispatch: manager yes; technician 403; a body without an assignee 400', async () => {
    const id = await incidentId();
    const post = (body: unknown) => dispatchRoute.POST(req(`/api/incidents/${id}/dispatch`, { method: 'POST', body }), params({ id }));
    as(null);
    expect((await post(dispatchBody)).status).toBe(401);
    as('technician');
    expect((await post(dispatchBody)).status).toBe(403);
    expect((await assigneesRoute.GET(req('/api/workorders/assignees'))).status).toBe(403);
    as('manager');
    expect((await post({ title: 'x' })).status).toBe(400);
    const people = await (await assigneesRoute.GET(req('/api/workorders/assignees'))).json();
    expect(people.technicians).toContainEqual({ id: 'user-demo-technician', name: 'Demo technician' });
    const res = await post(dispatchBody);
    expect(res.status).toBe(201);
    const { incident } = await res.json();
    expect(incident).toMatchObject({ status: 'dispatched', workOrder: { status: 'requested', assignee: { userId: 'user-demo-technician' } } });
    expect((await post(dispatchBody)).status).toBe(409);
  });

  it('POST /api/incidents (from an early warning): technician 403, bad body 400', async () => {
    as('technician');
    expect((await incidentsRoute.POST(req('/api/incidents', { method: 'POST', body: { buildingId: B, fromPrediction: { sensorId: 's' } } }))).status).toBe(403);
    as('manager');
    expect((await incidentsRoute.POST(req('/api/incidents', { method: 'POST', body: { buildingId: B } }))).status).toBe(400);
  });
});

describe('work orders', () => {
  async function dispatched(): Promise<string> {
    const id = await incidentId();
    as('manager');
    const res = await dispatchRoute.POST(req(`/api/incidents/${id}/dispatch`, { method: 'POST', body: dispatchBody }), params({ id }));
    return (await res.json()).incident.workOrderId;
  }
  const act = (id: string, body: unknown) => orderRoute.POST(req(`/api/workorders/${id}`, { method: 'POST', body }), params({ id }));

  it('the assigned technician works the job; another technician cannot; a viewer cannot', async () => {
    const id = await dispatched();
    as('technician', 'user-other-technician');
    expect((await act(id, { type: 'accept' })).status).toBe(403);
    expect((await (await ordersRoute.GET(req('/api/workorders?assignee=user-demo-technician'))).json()).workOrders).toEqual([]);
    as('viewer');
    expect((await act(id, { type: 'accept' })).status).toBe(403);
    as(null);
    expect((await act(id, { type: 'accept' })).status).toBe(401);
    expect((await ordersRoute.GET(req('/api/workorders'))).status).toBe(401);

    as('technician');
    const mine = await (await ordersRoute.GET(req('/api/workorders?assignee=me'))).json();
    expect(mine.workOrders.map((o: { id: string }) => o.id)).toEqual([id]);
    expect((await act(id, { type: 'explode' })).status).toBe(400);
    expect((await act(id, { type: 'complete' })).status).toBe(409); // not started yet
    const accepted = await act(id, { type: 'accept' });
    expect(accepted.status).toBe(200);
    const { job } = await accepted.json();
    expect(job).toMatchObject({ canUpdate: true, system: { label: 'Demo Maintenance', test: true }, workOrder: { status: 'assigned' } });
    const read = await (await orderRoute.GET(req(`/api/workorders/${id}`), params({ id }))).json();
    expect(read.job.workOrder.id).toBe(id);
    expect((await orderRoute.GET(req('/api/workorders/nope'), params({ id: 'nope' }))).status).toBe(404);
  });

  it('webhook: authenticated by token, not by session', async () => {
    const id = await dispatched();
    const order = (await w.store.getWorkOrder('tenant-demo', id))!;
    as(null); // no session at all
    const held = (await w.mockStore.get(order.externalId!))!;
    const update = { ...toUpdate(held), status: 'in_progress' as const, updatedAt: new Date(Date.now() + 1000).toISOString() };
    expect((await webhookRoute.POST(mockWebhookRequest(update, 'wrong-token'), params({ system: 'mock' }))).status).toBe(401);
    expect((await webhookRoute.POST(new Request('http://localhost/x', { method: 'POST', body: '{}' }), params({ system: 'mock' }))).status).toBe(401);
    expect((await webhookRoute.POST(mockWebhookRequest(update, TOKEN), params({ system: 'generic-rest' }))).status).toBe(404);
    expect((await w.store.getWorkOrder('tenant-demo', id))!.status).toBe('requested');
    const res = await webhookRoute.POST(mockWebhookRequest(update, TOKEN), params({ system: 'mock' }));
    expect(res.status).toBe(200);
    expect((await w.store.getWorkOrder('tenant-demo', id))!.status).toBe('in_progress');
  });

  it('the mock system’s own API: readable when signed in, a technician acts only on their own, pushes back through the webhook', async () => {
    const id = await dispatched();
    const externalId = (await w.store.getWorkOrder('tenant-demo', id))!.externalId!;
    const mockAct = (body: unknown) => mockOrderRoute.POST(req(`/api/maintenance/mock/workorders/${externalId}`, { method: 'POST', body }), params({ id: externalId }));
    as(null);
    expect((await mockListRoute.GET(req('/api/maintenance/mock/workorders'))).status).toBe(401);
    expect((await mockAct({ type: 'accept' })).status).toBe(401);
    as('viewer');
    const list = await (await mockListRoute.GET(req('/api/maintenance/mock/workorders'))).json();
    expect(list).toMatchObject({ system: 'Demo Maintenance', test: true });
    expect(list.notice).toContain('stand-in for your real maintenance system');
    expect((await mockAct({ type: 'accept' })).status).toBe(403);
    as('technician', 'user-other-technician');
    expect((await mockAct({ type: 'accept' })).status).toBe(403);
    as('admin', 'user-x');
    current.session = sessionOf('admin', 'user-x', 'tenant-other');
    expect((await mockOrderRoute.GET(req(`/api/maintenance/mock/workorders/${externalId}`), params({ id: externalId }))).status).toBe(404);
    as('technician');
    const res = await mockAct({ type: 'note', body: 'Breaker Q3 tripped', actor: 'Somebody Else' });
    expect(res.status).toBe(200);
    expect((await res.json()).workOrder.notes).toMatchObject([{ author: 'Demo technician', body: 'Breaker Q3 tripped' }]);
    // …and the twin's mirror already has it, delivered through the webhook path.
    expect((await w.store.getWorkOrder('tenant-demo', id))!.notes.map((n) => [n.body, n.source])).toEqual([['Breaker Q3 tripped', 'external']]);
  });
});

/**
 * The maintenance connector contract, run against the mock maintenance system
 * ("Demo Maintenance"), plus the mirror: webhook, idempotent updates, sync-on-read.
 * A real connector should pass `contract(...)` unchanged.
 */
import { describe, expect, it } from 'vitest';
import { MemoryHandoffStore } from '@/lib/incidents/store';
import { GenericRestConfigSchema } from '@/lib/maintenance/genericRest';
import { WEBHOOK_TOKEN_HEADER, createMockConnector, mockWebhookRequest, mockWebhookToken, tokenMatches } from '@/lib/maintenance/mock/connector';
import { MemoryMockStore, MockActionSchema, createMockMaintenance, toUpdate } from '@/lib/maintenance/mock/system';
import { CONNECTORS, DEFAULT_MAINTENANCE_SYSTEM, connectorInfo } from '@/lib/maintenance/registry';
import { applyUpdate, createWorkOrderService } from '@/lib/maintenance/serviceCore';
import { WorkOrderUpdateSchema, type MaintenanceConnector, type NewWorkOrder, type WorkOrder } from '@/lib/platform';
import { DEMO_TENANT_ID } from '@/lib/platform';
import { TOKEN, sessionOf } from './incidents-helpers';

const T0 = Date.UTC(2026, 5, 10, 18, 0, 0);
const input: NewWorkOrder = {
  tenantId: DEMO_TENANT_ID, buildingId: '2200-westlake', incidentId: 'inc-1', title: 'Freezer warming', description: 'Rack tripped',
  priority: 'high', location: 'Whole Foods Market · Refrigeration Racks A/B', affectedEquipmentIds: ['w22-hvac-wf-rack'],
  requestedBy: 'Demo manager', twinUrl: 'https://twin.example/alerts?incident=inc-1',
  assignee: { userId: 'user-demo-technician', name: 'Demo technician', externalId: 'user-demo-technician' },
};

function setup() {
  let now = T0;
  const mock = createMockMaintenance({ store: new MemoryMockStore(), now: () => now });
  const connector = createMockConnector(mock, () => TOKEN);
  return { mock, connector, tick: (ms: number) => (now += ms), clock: () => now };
}

/** What every connector must do. */
function contract(name: string, make: () => { connector: MaintenanceConnector }) {
  describe(`connector contract — ${name}`, () => {
    it('creates a work order and returns its id, link and state', async () => {
      const { connector } = make();
      const created = await connector.createWorkOrder(input);
      expect(WorkOrderUpdateSchema.safeParse(created).success).toBe(true);
      expect(created.externalId).toBeTruthy();
      expect(created.externalUrl).toBeTruthy();
      expect(created.status).toBe('requested');
      expect(created.assignee).toMatchObject({ name: 'Demo technician' });
      const other = await connector.createWorkOrder(input);
      expect(other.externalId).not.toBe(created.externalId);
    });

    it('reads it back; an unknown id is null', async () => {
      const { connector } = make();
      const created = await connector.createWorkOrder(input);
      expect(await connector.getWorkOrder(created.externalId)).toMatchObject({ externalId: created.externalId, status: 'requested' });
      expect(await connector.getWorkOrder('does-not-exist')).toBeNull();
    });

    it('adds a note and reports it with a stable id', async () => {
      const { connector } = make();
      const { externalId } = await connector.createWorkOrder(input);
      const note = await connector.addNote(externalId, { author: 'Dana', body: 'Access via the loading dock' });
      expect(note.externalId).toBeTruthy();
      const state = await connector.getWorkOrder(externalId);
      expect(state!.notes).toEqual([{ externalId: note.externalId, author: 'Dana', body: 'Access via the loading dock', createdAt: note.createdAt }]);
    });

    it('takes a technician through accept → ETA → start → hold → resume → hours → photo → complete', async () => {
      const { connector } = make();
      const { externalId } = await connector.createWorkOrder(input);
      const update = connector.updateWorkOrder!.bind(connector);
      const actor = 'Demo technician';
      expect((await update(externalId, { actor, status: 'assigned' })).status).toBe('assigned');
      const eta = new Date(T0 + 3_600_000).toISOString();
      expect((await update(externalId, { actor, eta })).eta).toBe(eta);
      expect((await update(externalId, { actor, status: 'in_progress' })).status).toBe('in_progress');
      expect((await update(externalId, { actor, status: 'on_hold' })).status).toBe('on_hold');
      expect((await update(externalId, { actor, status: 'in_progress' })).status).toBe('in_progress');
      expect((await update(externalId, { actor, addLabourHours: 1 })).labourHours).toBe(1);
      expect((await update(externalId, { actor, addLabourHours: 0.5 })).labourHours).toBe(1.5);
      const withPhoto = await update(externalId, { actor, attachment: { name: 'rack.jpg', contentType: 'image/jpeg', sizeBytes: 2048 } });
      expect(withPhoto.attachments).toMatchObject([{ name: 'rack.jpg', contentType: 'image/jpeg', sizeBytes: 2048, url: null, addedBy: actor }]);
      const done = await update(externalId, { actor, status: 'completed' });
      expect(done.status).toBe('completed');
      expect(WorkOrderUpdateSchema.safeParse(done).success).toBe(true);
    });

    it('refuses a status change the work order cannot make, and any change once it is completed', async () => {
      const { connector } = make();
      const { externalId } = await connector.createWorkOrder(input);
      await expect(connector.updateWorkOrder!(externalId, { actor: 'x', status: 'completed' })).rejects.toMatchObject({ status: 409 });
      await connector.updateWorkOrder!(externalId, { actor: 'x', status: 'in_progress' });
      await connector.updateWorkOrder!(externalId, { actor: 'x', status: 'completed' });
      await expect(connector.addNote(externalId, { author: 'x', body: 'late' })).rejects.toMatchObject({ status: 409 });
    });
  });
}

contract('Demo Maintenance (mock)', setup);

describe('mock maintenance system', () => {
  it('is registered as the default, marked as test data; the REST example is disabled', () => {
    expect(DEFAULT_MAINTENANCE_SYSTEM).toBe('mock');
    expect(connectorInfo('mock')).toMatchObject({ label: 'Demo Maintenance', enabled: true, test: true });
    expect(CONNECTORS.find((c) => c.system === 'generic-rest')).toMatchObject({ enabled: false, test: false });
    expect(GenericRestConfigSchema.safeParse({ baseUrl: 'https://cmms.example.com/api', secretRef: 'env:CMMS_API_TOKEN' }).success).toBe(true);
    expect(GenericRestConfigSchema.safeParse({ baseUrl: 'https://cmms.example.com/api', secretRef: 'plain-secret' }).success).toBe(false);
  });

  it('parts travel as a note; photo actions carry details only', async () => {
    const { mock } = setup();
    const order = await mock.create(input);
    const after = await mock.act(order.id, { type: 'parts', parts: 'Contactor 40 A', actor: 'Tech' });
    expect(after.parts).toBe('Contactor 40 A');
    expect(after.notes.map((n) => n.body)).toEqual(['Parts used: Contactor 40 A']);
    expect(MockActionSchema.safeParse({ type: 'photo', name: 'a.jpg', contentType: 'image/jpeg', actor: 'Tech', data: 'base64…' }).success).toBe(true);
    expect(Object.keys(MockActionSchema.parse({ type: 'photo', name: 'a.jpg', contentType: 'image/jpeg', actor: 'Tech', data: 'x' }))).not.toContain('data');
  });

  it('reports every change to the twin, and a failing report does not fail the change', async () => {
    const { mock } = setup();
    const seen: string[] = [];
    mock.setNotify(async (u) => {
      seen.push(u.status!);
      throw new Error('twin is down');
    });
    const order = await mock.create(input);
    const original = console.warn;
    console.warn = () => undefined;
    try {
      expect((await mock.act(order.id, { type: 'accept', actor: 'Tech' })).status).toBe('assigned');
    } finally {
      console.warn = original;
    }
    expect(seen).toEqual(['assigned']);
  });
});

describe('webhook', () => {
  it('accepts only a request with the right token and a work order update', async () => {
    const { mock, connector } = setup();
    const update = toUpdate(await mock.create(input));
    expect(await connector.parseWebhook!(mockWebhookRequest(update, TOKEN))).toMatchObject({ externalId: update.externalId });
    expect(await connector.parseWebhook!(mockWebhookRequest(update, 'wrong'))).toBeNull();
    expect(await connector.parseWebhook!(new Request('http://x/', { method: 'POST', body: JSON.stringify({ event: 'workorder.updated', workOrder: update }) }))).toBeNull();
    const headers = { [WEBHOOK_TOKEN_HEADER]: TOKEN };
    expect(await connector.parseWebhook!(new Request('http://x/', { method: 'POST', headers, body: 'not json' }))).toBeNull();
    expect(await connector.parseWebhook!(new Request('http://x/', { method: 'POST', headers, body: JSON.stringify({ event: 'other', workOrder: update }) }))).toBeNull();
    expect(await connector.parseWebhook!(new Request('http://x/', { method: 'POST', headers, body: JSON.stringify({ event: 'workorder.updated', workOrder: { status: 'completed' } }) }))).toBeNull();
  });

  it('the default token is derived, stable and not empty; comparison is exact', () => {
    expect(mockWebhookToken()).toBe(mockWebhookToken());
    expect(mockWebhookToken().length).toBeGreaterThanOrEqual(32);
    expect(tokenMatches('abc', 'abc')).toBe(true);
    expect(tokenMatches('abc', 'abd')).toBe(false);
    expect(tokenMatches(null, 'abc')).toBe(false);
    expect(tokenMatches('', '')).toBe(false);
  });

  function mirror() {
    const s = setup();
    const store = new MemoryHandoffStore();
    store.technicians.push({ id: 'user-demo-technician', name: 'Demo technician', email: 't@example.invalid', tenantId: DEMO_TENANT_ID });
    const audits: string[] = [];
    const service = createWorkOrderService({
      store, connector: (system) => (system === 'mock' ? s.connector : null), defaultSystem: 'mock', now: s.clock, log: () => undefined,
      audit: async (e) => {
        audits.push(e.action);
        return null;
      },
    });
    return { ...s, store, service, audits };
  }
  const context = { buildingId: '2200-westlake', incidentId: null, location: null, affectedEquipmentIds: [], twinUrl: null };
  const dispatch = { title: 'Job', description: '', priority: 'normal' as const, assigneeUserId: 'user-demo-technician' };

  it('the endpoint: 401 without the token, 404 for an unknown system or work order, 200 and the mirror updated otherwise', async () => {
    const m = mirror();
    const order = await m.service.dispatch(sessionOf('manager'), dispatch, context);
    // Somebody acts inside the maintenance system; no notification reaches the twin yet.
    const changed = toUpdate(await m.mock.act(order.externalId!, { type: 'accept', actor: 'Demo technician' }));
    expect((await m.store.getWorkOrder(DEMO_TENANT_ID, order.id))!.status).toBe('requested');

    expect((await m.service.webhook('mock', mockWebhookRequest(changed, 'wrong'))).status).toBe(401);
    expect((await m.service.webhook('nope', mockWebhookRequest(changed, TOKEN))).status).toBe(404);
    expect((await m.service.webhook('mock', mockWebhookRequest({ ...changed, externalId: 'DM-UNKNOWN' }, TOKEN))).status).toBe(404);
    expect((await m.store.getWorkOrder(DEMO_TENANT_ID, order.id))!.status).toBe('requested');

    const accepted = await m.service.webhook('mock', mockWebhookRequest(changed, TOKEN));
    expect(accepted).toMatchObject({ status: 200, body: { ok: true, workOrderId: order.id, status: 'assigned' } });
    expect((await m.store.getWorkOrder(DEMO_TENANT_ID, order.id))!.status).toBe('assigned');
    // The same delivery again changes nothing and is not audited twice.
    await m.service.webhook('mock', mockWebhookRequest(changed, TOKEN));
    expect(m.audits).toEqual(['workorder.dispatch', 'workorder.sync']);
  });

  it('sync on read: a stale mirror is refreshed from the maintenance system, a fresh one is not', async () => {
    const m = mirror();
    const order = await m.service.dispatch(sessionOf('manager'), dispatch, context);
    await m.mock.act(order.externalId!, { type: 'note', body: 'On my way', actor: 'Demo technician' });
    m.tick(5_000);
    expect((await m.service.get(sessionOf('viewer'), order.id)).notes).toHaveLength(0); // read 5 s after the last sync
    m.tick(60_000);
    const refreshed = await m.service.get(sessionOf('viewer'), order.id);
    expect(refreshed.notes.map((n) => [n.body, n.source])).toEqual([['On my way', 'external']]);
    expect(refreshed.syncedAt).toBe(new Date(m.clock()).toISOString());
  });
});

describe('applyUpdate', () => {
  const base: WorkOrder = {
    id: 'wo-1', tenantId: DEMO_TENANT_ID, buildingId: 'b', incidentId: null, externalSystem: 'mock', externalId: 'DM-1', externalUrl: null,
    title: 'Job', description: '', priority: 'normal', status: 'assigned', assignee: { userId: 'u1', name: 'Sam', externalId: 'ext-7' },
    eta: null, notes: [], attachments: [], labourHours: null, createdAt: new Date(T0).toISOString(), updatedAt: new Date(T0).toISOString(), completedAt: null, syncedAt: null,
  };
  const at = new Date(T0 + 60_000).toISOString();

  it('absent fields are unchanged; the same update twice changes nothing the second time', () => {
    const update = { externalId: 'DM-1', status: 'in_progress' as const, notes: [{ externalId: 'n1', author: 'Sam', body: 'Started', createdAt: at }], updatedAt: at };
    const first = applyUpdate(base, update, at);
    expect(first.changed).toBe(true);
    expect(first.order).toMatchObject({ status: 'in_progress', assignee: { userId: 'u1', name: 'Sam' }, eta: null, updatedAt: at });
    expect(first.events).toEqual(['Work started']);
    const second = applyUpdate(first.order, update, at);
    expect(second.changed).toBe(false);
    expect(second.events).toEqual([]);
    expect(second.order.notes).toHaveLength(1);
  });

  it('keeps our user id when the system knows the technician only by its own id', () => {
    const { order } = applyUpdate(base, { externalId: 'DM-1', assignee: { name: 'Samuel K.', externalId: 'ext-7' }, updatedAt: at }, at);
    expect(order.assignee).toEqual({ userId: 'u1', name: 'Samuel K.', externalId: 'ext-7' });
    const reassigned = applyUpdate(base, { externalId: 'DM-1', assignee: { name: 'Robin', externalId: 'ext-9' }, updatedAt: at }, at);
    expect(reassigned.order.assignee).toEqual({ userId: null, name: 'Robin', externalId: 'ext-9' });
    expect(reassigned.events).toEqual(['Assigned to Robin']);
  });
});

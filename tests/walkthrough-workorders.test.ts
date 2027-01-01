/**
 * Walk-through findings 1, 2 and 7 on the in-memory stores.
 *
 * 1. A work order became "Completed" without Complete being pressed. Whatever
 *    the cause was, the rules are: a status change is validated against the
 *    transition rules in the twin, it is attributable (audit + timeline name
 *    who or what made it), a stale report never puts a job back, a requester
 *    who cannot see an incident's simulation never changes it or its work
 *    order, and a job is only ever completed by an explicit complete action.
 * 2. "Still out of limits after the fix" goes back to the technician as
 *    "needs another look"; the technician reopens the same job (or a follow-up
 *    job is created when the maintenance system cannot reopen).
 * 7. Test data — simulated incidents and the test work orders raised for
 *    them — can be cleared and is purged after the retention period; nothing
 *    that comes from real alarms is ever touched.
 */
import { describe, expect, it } from 'vitest';
import { followUpDue, refreshFollowUps } from '@/lib/incidents/followUp';
import { VERIFY_GRACE_MS } from '@/lib/incidents/reconcile';
import { STILL_OUT_REASON } from '@/lib/incidents/serviceCore';
import type { IncidentRecord } from '@/lib/incidents/types';
import { mockWebhookRequest } from '@/lib/maintenance/mock/connector';
import { MOCK_SYSTEM, toUpdate } from '@/lib/maintenance/mock/system';
import { REOPENED_EVENT, RULE_ACTOR, applyUpdate } from '@/lib/maintenance/serviceCore';
import { startScenario } from '@/lib/monitoring/scenarios';
import { SIMULATED_RETENTION_MS } from '@/lib/monitoring/store';
import type { SimulationState } from '@/lib/monitoring/types';
import {
  WORK_ORDER_STATUSES,
  canReachWorkOrder,
  canReopenWorkOrder,
  canTransitionWorkOrder,
  type MaintenanceConnector,
  type WorkOrder,
  type WorkOrderStatus,
} from '@/lib/platform';
import { DAY, HOUR, MIN, westlake } from './helpers';
import { TOKEN, sessionOf, world2, type World2, type WorldOptions } from './walkthrough-helpers';

const T0 = Date.UTC(2026, 5, 10, 18, 0, 0);
const admin = sessionOf('admin');
const manager = sessionOf('manager');
const technician = sessionOf('technician');
const otherTech = sessionOf('technician', 'user-other-technician');
const viewer = sessionOf('viewer');
const dispatchInput = { title: 'Fix the freezer', description: 'Compressor rack tripped', priority: 'high' as const, assigneeUserId: 'user-demo-technician' };

/** A fault → one incident → a work order sent to the demo technician. */
async function dispatched(options: WorldOptions = {}) {
  const w = world2(westlake, options);
  const sim = startScenario({}, 'refrigeration-loss', T0);
  const [inc] = (await w.list(sim, T0 + 5 * MIN)).incidents;
  const detail = await w.incidents.dispatch(manager, inc.id, dispatchInput, w.ctx(sim, T0 + 6 * MIN), 'https://twin.example');
  return { w, sim, id: inc.id, orderId: detail.workOrderId!, externalId: detail.workOrder!.externalId! };
}

/** …worked and completed by the technician at T0 + 12 min, the fault still on. */
async function completed(options: WorldOptions = {}) {
  const d = await dispatched(options);
  d.w.at(T0 + 8 * MIN);
  await d.w.workOrders.act(technician, d.orderId, { type: 'accept' });
  d.w.at(T0 + 10 * MIN);
  await d.w.workOrders.act(technician, d.orderId, { type: 'start' });
  d.w.at(T0 + 12 * MIN);
  await d.w.workOrders.act(technician, d.orderId, { type: 'complete' });
  return d;
}

const statusEvents = (w: World2, id: string) => w.events(id).filter((e) => e.type === 'workorder').map((e) => `${e.actor}: ${e.text}`);

// ─── 1. Status changes ───────────────────────────────────────────────────────

describe('transition rules', () => {
  it('the ordinary rules never leave a final state; reopening is a path of its own, from completed only', () => {
    for (const to of WORK_ORDER_STATUSES) {
      expect(canTransitionWorkOrder('completed', to)).toBe(false);
      expect(canTransitionWorkOrder('cancelled', to)).toBe(false);
      expect(canTransitionWorkOrder('cancelled', to, 'reopen')).toBe(false);
      expect(canTransitionWorkOrder('completed', to, 'reopen')).toBe(to === 'in_progress');
    }
    expect(WORK_ORDER_STATUSES.filter(canReopenWorkOrder)).toEqual(['completed']);
    // Nothing but the reopen path reaches a working state from a finished one.
    for (const from of ['completed', 'cancelled'] as const) for (const to of WORK_ORDER_STATUSES) expect(canReachWorkOrder(from, to)).toBe(false);
  });

  it('reachable in several steps: what a polled system may report between two reads', () => {
    expect(canReachWorkOrder('requested', 'completed')).toBe(true);
    expect(canReachWorkOrder('assigned', 'completed')).toBe(true);
    expect(canReachWorkOrder('on_hold', 'completed')).toBe(true);
    expect(canReachWorkOrder('in_progress', 'assigned')).toBe(false); // work that has started does not go back to the queue
    expect(canReachWorkOrder('on_hold', 'requested')).toBe(false);
    expect(canReachWorkOrder('in_progress', 'in_progress')).toBe(false);
  });
});

describe('a status change is validated in the twin, not only by the maintenance system', () => {
  /** A maintenance system that writes whatever status it is asked to. */
  const permissive = (calls: WorkOrderStatus[]) => (real: MaintenanceConnector): MaintenanceConnector => ({
    ...real,
    async updateWorkOrder(externalId, change) {
      if (change.status) calls.push(change.status);
      const current = (await real.getWorkOrder(externalId))!;
      return { ...current, ...(change.status ? { status: change.status } : {}), updatedAt: new Date(Date.parse(current.updatedAt) + 1000).toISOString() };
    },
  });

  it('on hold → completed is refused with 409 and never reaches the maintenance system', async () => {
    const calls: WorkOrderStatus[] = [];
    const { w, orderId } = await dispatched({ connector: permissive(calls) });
    w.at(T0 + 8 * MIN);
    await w.workOrders.act(technician, orderId, { type: 'accept' });
    await w.workOrders.act(technician, orderId, { type: 'hold' });
    expect(w.order(orderId).status).toBe('on_hold');
    calls.length = 0;
    await expect(w.workOrders.act(technician, orderId, { type: 'complete' })).rejects.toMatchObject({ status: 409, message: 'A work order that is on hold cannot be set to completed' });
    expect(calls).toEqual([]);
    expect(w.order(orderId).status).toBe('on_hold');
    expect(w.audits.map((a) => a.action)).not.toContain('workorder.complete');
  });

  it('requested → completed and requested → on hold are refused; resume (on hold → in progress) is allowed', async () => {
    const calls: WorkOrderStatus[] = [];
    const { w, orderId } = await dispatched({ connector: permissive(calls) });
    w.at(T0 + 8 * MIN);
    await expect(w.workOrders.act(technician, orderId, { type: 'complete' })).rejects.toMatchObject({ status: 409 });
    await expect(w.workOrders.act(technician, orderId, { type: 'hold' })).rejects.toMatchObject({ status: 409 });
    expect(calls).toEqual([]);
    await w.workOrders.act(technician, orderId, { type: 'start' });
    await w.workOrders.act(technician, orderId, { type: 'hold' });
    expect((await w.workOrders.act(technician, orderId, { type: 'start' })).status).toBe('in_progress');
    expect(calls).toEqual(['in_progress', 'on_hold', 'in_progress']);
  });
});

describe('the walk-through sequence', () => {
  it('accept → fix time → start → hold → note → resume stays In progress, through every later poll, sync and webhook replay', async () => {
    const { w, sim, id, orderId, externalId } = await dispatched();
    w.at(T0 + 8 * MIN);
    await w.workOrders.act(technician, orderId, { type: 'accept' });
    const whenAccepted = toUpdate((await w.mock.get(externalId))!);
    await w.workOrders.act(technician, orderId, { type: 'eta', eta: new Date(T0 + HOUR).toISOString() });
    w.at(T0 + 9 * MIN);
    await w.workOrders.act(technician, orderId, { type: 'start' });
    w.at(T0 + 10 * MIN);
    await w.workOrders.act(technician, orderId, { type: 'hold' });
    const whenOnHold = toUpdate((await w.mock.get(externalId))!);
    await w.workOrders.act(technician, orderId, { type: 'note', body: 'Waiting for a contactor' });
    w.at(T0 + 11 * MIN);
    expect((await w.workOrders.act(technician, orderId, { type: 'start' })).status).toBe('in_progress');

    // Everything that happens without anyone pressing Complete: polls by the office and by the technician's
    // phone, the mirror being refreshed from the maintenance system, and reports that arrive late or twice.
    for (let minute = 12; minute <= 40; minute += 2) {
      const now = T0 + minute * MIN;
      await w.list(sim, now);
      await w.list(sim, now, technician);
      await w.workOrders.list(technician, { assignee: 'me' });
      await w.workOrders.get(technician, orderId);
      expect(await refreshFollowUps(w.incidents, technician, await w.workOrders.list(technician), w.ctx(sim, now))).toBe(false);
    }
    await w.workOrders.webhook(MOCK_SYSTEM, mockWebhookRequest(whenOnHold, TOKEN));
    await w.workOrders.webhook(MOCK_SYSTEM, mockWebhookRequest(whenAccepted, TOKEN));

    expect(w.order(orderId)).toMatchObject({ status: 'in_progress', completedAt: null });
    expect((await w.mock.get(externalId))!.status).toBe('in_progress');
    expect(statusEvents(w, id)).not.toContain('Demo technician: Work completed');
    expect(w.events(id).some((e) => e.text === 'Work completed')).toBe(false);
    expect(w.audits.some((a) => a.action === 'workorder.complete')).toBe(false);
    // The technician's later work still goes through.
    await expect(w.workOrders.act(technician, orderId, { type: 'hours', hours: 1 })).resolves.toMatchObject({ labourHours: 1 });
  });

  it('a job is only completed by an explicit complete action: not when the alarms clear, the simulation is reset or the incident is closed', async () => {
    const { w, sim, id, orderId } = await dispatched();
    w.at(T0 + 8 * MIN);
    await w.workOrders.act(technician, orderId, { type: 'start' });

    // The fault is repaired: the incident waits for the job.
    const repaired: SimulationState = { 'refrigeration-loss': { ...sim['refrigeration-loss']!, endedAt: T0 + 15 * MIN } };
    const view = (await w.list(repaired, T0 + 40 * MIN)).incidents[0];
    expect(view).toMatchObject({ status: 'in_progress', verification: { state: 'readings-normal' } });
    expect(w.order(orderId).status).toBe('in_progress');

    // The visitor resets the simulator (no runs left), and looks again.
    await w.list({}, T0 + 41 * MIN);
    expect(w.order(orderId).status).toBe('in_progress');

    // The office closes the incident: the job is still the technician's to finish.
    await w.incidents.update(manager, id, { status: 'closed' }, w.ctx(repaired, T0 + 42 * MIN));
    await w.list(repaired, T0 + 43 * MIN);
    expect(w.incident(id).status).toBe('closed');
    expect(w.order(orderId)).toMatchObject({ status: 'in_progress', completedAt: null });
    expect(w.events(id).some((e) => e.text === 'Work completed')).toBe(false);
  });
});

describe('a requester who cannot see an incident’s simulation never changes it or its work order', () => {
  it('another visitor — with their own run of the same scenario, or with none — polls through and past the verification period', async () => {
    const { w, id, orderId } = await completed();
    const incidentBefore = w.incident(id);
    const orderBefore = w.order(orderId);
    const eventsBefore = w.events(id).length;

    const other = startScenario({}, 'refrigeration-loss', T0); // same scenario, same slot, another run
    for (const simulation of [other, {} as SimulationState]) {
      for (const minute of [13, 20, 28, 40, 90]) {
        for (const session of [admin, manager, technician]) {
          await w.list(simulation, T0 + minute * MIN, session);
          const orders = await w.workOrders.list(session);
          await refreshFollowUps(w.incidents, session, orders, w.ctx(simulation, T0 + minute * MIN));
          expect(await w.incidents.get(session, id, w.ctx(simulation, T0 + minute * MIN))).toBeNull();
        }
      }
    }
    expect(w.incident(id)).toEqual(incidentBefore);
    expect(w.order(orderId)).toEqual(orderBefore);
    expect(w.events(id)).toHaveLength(eventsBefore);
    expect(w.audits.some((a) => a.action === 'workorder.needs_another_look')).toBe(false);

    // The other visitor's own incident is a different one, and theirs alone.
    const theirs = (await w.list(other, T0 + 91 * MIN)).incidents;
    expect(theirs).toHaveLength(1);
    expect(theirs[0].id).not.toBe(id);
    expect(theirs[0].workOrder).toBeNull();
  });

  it('another visitor’s simulation ending (their alarms clearing) resolves their incident, not this one', async () => {
    const { w, sim, id, orderId } = await dispatched();
    w.at(T0 + 8 * MIN);
    await w.workOrders.act(technician, orderId, { type: 'start' });
    expect((await w.list(sim, T0 + 8 * MIN)).incidents[0].status).toBe('in_progress');
    const other = startScenario({}, 'refrigeration-loss', T0);
    const [theirs] = (await w.list(other, T0 + 9 * MIN)).incidents;
    const ended: SimulationState = { 'refrigeration-loss': { ...other['refrigeration-loss']!, endedAt: T0 + 10 * MIN } };
    const after = (await w.list(ended, T0 + 40 * MIN)).incidents;
    expect(after.find((i) => i.id === theirs.id)).toMatchObject({ status: 'resolved' });
    expect(w.incident(id).status).toBe('in_progress');
    expect(w.order(orderId).status).toBe('in_progress');
    expect((await w.list(sim, T0 + 41 * MIN)).incidents[0]).toMatchObject({ id, status: 'in_progress', activeAlertCount: 1 });
  });
});

describe('reports from the maintenance system are checked before they change the mirror', () => {
  const base: WorkOrder = {
    id: 'wo-1', tenantId: 'tenant-demo', buildingId: 'b', incidentId: null, externalSystem: 'mock', externalId: 'X-1', externalUrl: null,
    title: 'T', description: '', priority: 'normal', status: 'in_progress', assignee: null, eta: null, notes: [], attachments: [], labourHours: null,
    createdAt: '2026-05-01T10:00:00.000Z', updatedAt: '2026-05-01T10:10:00.000Z', completedAt: null, syncedAt: null,
  };

  it('a report older than the mirror contributes its notes and nothing else', () => {
    const late = applyUpdate(base, {
      externalId: 'X-1', status: 'on_hold', eta: '2026-05-01T12:00:00.000Z', labourHours: 3, updatedAt: '2026-05-01T10:05:00.000Z',
      notes: [{ externalId: 'n1', author: 'Pat', body: 'seen', createdAt: '2026-05-01T10:04:00.000Z' }],
    }, '2026-05-01T10:11:00.000Z');
    expect(late.stale).toBe(true);
    expect(late.order).toMatchObject({ status: 'in_progress', eta: null, labourHours: null, updatedAt: base.updatedAt });
    expect(late.order.notes.map((n) => n.body)).toEqual(['seen']);
    expect(late.events).toEqual([]);
  });

  it('a stale "completed" cannot complete a job, and a stale anything cannot undo a completion', () => {
    const late = applyUpdate(base, { externalId: 'X-1', status: 'completed', updatedAt: '2026-05-01T10:09:59.999Z' }, '2026-05-01T10:11:00.000Z');
    expect(late.order.status).toBe('in_progress');
    const done = { ...base, status: 'completed' as const, completedAt: '2026-05-01T10:20:00.000Z', updatedAt: '2026-05-01T10:20:00.000Z' };
    const undo = applyUpdate(done, { externalId: 'X-1', status: 'in_progress', updatedAt: '2026-05-01T10:19:00.000Z' }, '2026-05-01T10:21:00.000Z');
    expect(undo.order).toMatchObject({ status: 'completed', completedAt: done.completedAt });
  });

  it('a status that does not follow from the mirror’s is reported as rejected and not applied', () => {
    for (const [from, to] of [['completed', 'assigned'], ['completed', 'requested'], ['cancelled', 'in_progress'], ['in_progress', 'requested'], ['on_hold', 'assigned']] as const) {
      const r = applyUpdate({ ...base, status: from }, { externalId: 'X-1', status: to, updatedAt: '2026-05-01T10:30:00.000Z' }, '2026-05-01T10:31:00.000Z');
      expect(r.rejected).toEqual({ from, to });
      expect(r.order.status).toBe(from);
      expect(r.events).toEqual([]);
    }
  });

  it('several steps at once are accepted; a completed job reported in progress is a reopening', () => {
    const jump = applyUpdate({ ...base, status: 'assigned' }, { externalId: 'X-1', status: 'completed', updatedAt: '2026-05-01T10:30:00.000Z' }, '2026-05-01T10:31:00.000Z');
    expect(jump).toMatchObject({ status: { from: 'assigned', to: 'completed', reopened: false }, order: { status: 'completed', completedAt: '2026-05-01T10:30:00.000Z' } });
    const again = applyUpdate(jump.order, { externalId: 'X-1', status: 'in_progress', updatedAt: '2026-05-01T10:50:00.000Z' }, '2026-05-01T10:51:00.000Z');
    expect(again).toMatchObject({ status: { from: 'completed', to: 'in_progress', reopened: true }, order: { status: 'in_progress', completedAt: null } });
    expect(again.events).toEqual([REOPENED_EVENT]);
  });

  it('through the webhook: a replayed older report leaves the job alone; an impossible status is refused and audited', async () => {
    const { w, id, orderId, externalId } = await dispatched();
    w.at(T0 + 8 * MIN);
    await w.workOrders.act(technician, orderId, { type: 'accept' });
    const whenAccepted = toUpdate((await w.mock.get(externalId))!);
    w.at(T0 + 9 * MIN);
    await w.workOrders.act(technician, orderId, { type: 'start' });
    w.at(T0 + 12 * MIN);
    await w.workOrders.act(technician, orderId, { type: 'complete' });
    const before = w.order(orderId);

    expect((await w.workOrders.webhook(MOCK_SYSTEM, mockWebhookRequest(whenAccepted, TOKEN))).body).toMatchObject({ status: 'completed' });
    expect(w.order(orderId)).toMatchObject({ status: 'completed', completedAt: before.completedAt });

    // Newer than the mirror, but "back to the queue" does not follow from completed.
    const impossible = { ...whenAccepted, status: 'assigned' as const, updatedAt: new Date(T0 + 13 * MIN).toISOString() };
    await w.workOrders.webhook(MOCK_SYSTEM, mockWebhookRequest(impossible, TOKEN));
    expect(w.order(orderId).status).toBe('completed');
    expect(w.audits.filter((a) => a.action === 'workorder.sync_rejected').map((a) => a.detail)).toEqual([
      expect.objectContaining({ via: 'webhook', from: 'completed', to: 'assigned' }),
    ]);
    expect(statusEvents(w, id).filter((t) => t.includes('accepted'))).toHaveLength(1);
  });

  it('sync on read works on the mirror as it is now, not on the copy the caller read earlier', async () => {
    const { w, orderId } = await dispatched();
    w.at(T0 + 8 * MIN);
    const earlier = w.order(orderId); // read by a poll that is about to sync …
    await w.workOrders.act(technician, orderId, { type: 'start' }); // … while the technician presses Start
    w.at(T0 + 9 * MIN);
    const synced = await w.workOrders.syncIfStale(earlier);
    expect(synced.status).toBe('in_progress');
    expect(w.order(orderId).status).toBe('in_progress');
  });
});

describe('every status change names who or what made it', () => {
  it('a technician’s change: their name on the timeline, their user and session in the audit trail, with from → to', async () => {
    const { w, id, orderId } = await dispatched();
    w.at(T0 + 8 * MIN);
    await w.workOrders.act(technician, orderId, { type: 'accept' });
    w.at(T0 + 9 * MIN);
    await w.workOrders.act(technician, orderId, { type: 'start' });
    w.at(T0 + 10 * MIN);
    await w.workOrders.act(technician, orderId, { type: 'hold' });
    w.at(T0 + 11 * MIN);
    await w.workOrders.act(technician, orderId, { type: 'start' });
    w.at(T0 + 12 * MIN);
    await w.workOrders.act(technician, orderId, { type: 'complete' });

    expect(statusEvents(w, id)).toEqual([
      'Demo technician: Work order accepted',
      'Demo technician: Work started',
      'Demo technician: Work put on hold',
      'Demo technician: Work resumed',
      'Demo technician: Work completed',
    ]);
    const acts = w.audits.filter((a) => a.action.startsWith('workorder.') && a.actorUserId === 'user-demo-technician');
    expect(acts.map((a) => [a.action, a.detail.from, a.detail.to, a.detail.sessionId])).toEqual([
      ['workorder.accept', 'requested', 'assigned', technician.id],
      ['workorder.start', 'assigned', 'in_progress', technician.id],
      ['workorder.hold', 'in_progress', 'on_hold', technician.id],
      ['workorder.start', 'on_hold', 'in_progress', technician.id],
      ['workorder.complete', 'in_progress', 'completed', technician.id],
    ]);
    // What the maintenance system reported is recorded too, with the person it named.
    const reported = w.audits.filter((a) => a.action === 'workorder.sync');
    expect(reported.at(-1)).toMatchObject({ actorLabel: 'Demo Maintenance', detail: { via: 'webhook', from: 'in_progress', to: 'completed', changedBy: 'Demo technician' } });
  });

  it('a change made inside the maintenance system by somebody else is attributed to them, and one learned by polling is audited', async () => {
    const { w, id, orderId, externalId } = await dispatched();
    w.at(T0 + 8 * MIN);
    await w.mock.act(externalId, { type: 'accept', actor: 'Back office (Sam)' });
    expect(statusEvents(w, id)).toEqual(['Back office (Sam): Work order accepted']);

    // A system without webhooks: the twin learns of the change when it next reads.
    w.mock.setNotify(async () => undefined);
    w.at(T0 + 9 * MIN);
    await w.mock.act(externalId, { type: 'status', status: 'in_progress', actor: 'Back office (Sam)' });
    expect(w.order(orderId).status).toBe('assigned');
    w.at(T0 + 12 * MIN);
    expect((await w.workOrders.get(technician, orderId)).status).toBe('in_progress');
    expect(statusEvents(w, id).at(-1)).toBe('Back office (Sam): Work started');
    expect(w.audits.at(-1)).toMatchObject({ action: 'workorder.sync', detail: { via: 'poll', from: 'assigned', to: 'in_progress', changedBy: 'Back office (Sam)' } });
  });
});

// ─── 2. Needs another look ───────────────────────────────────────────────────

describe('still out of limits after the fix → needs another look', () => {
  it('the job comes back to its technician, marked with the reason and the reading; it stays completed until they reopen it', async () => {
    const { w, sim, id, orderId } = await completed();
    // Inside the verification period: nothing yet.
    let view = (await w.list(sim, T0 + 12 * MIN + VERIFY_GRACE_MS - MIN)).incidents[0];
    expect(view.verification).toMatchObject({ state: 'verifying' });
    expect(view.workOrder!.followUp).toBeNull();

    view = (await w.list(sim, T0 + 40 * MIN)).incidents[0];
    expect(view.verification).toMatchObject({ state: 'still-out-of-limits', text: 'Still out of limits after the fix' });
    expect(view.workOrder).toMatchObject({ status: 'completed', followUp: { state: 'needs-another-look', reason: STILL_OUT_REASON, count: 1, completedAt: new Date(T0 + 12 * MIN).toISOString() } });
    expect(view.workOrder!.followUp!.reading).toMatch(/^Walk-In Freezer: -?\d+(\.\d)? °F — High limit 5 °F$/);

    // On the technician's own list, and on the incident timeline, as the twin's rule.
    const mine = await w.workOrders.list(technician, { assignee: 'me' });
    expect(mine.find((o) => o.id === orderId)!.followUp).toMatchObject({ state: 'needs-another-look' });
    const entry = w.events(id).filter((e) => e.text.startsWith('Needs another look'));
    expect(entry).toHaveLength(1);
    expect(entry[0]).toMatchObject({ actor: RULE_ACTOR, type: 'workorder' });
    expect(entry[0].text).toContain('Sent back to Demo technician');
    expect(w.audits.filter((a) => a.action === 'workorder.needs_another_look')).toMatchObject([
      { actorLabel: RULE_ACTOR, actorUserId: null, targetId: orderId, detail: { rule: 'still out of limits after the verification period', count: 1 } },
    ]);

    // Looking again changes nothing more.
    await w.list(sim, T0 + 50 * MIN);
    await w.list(sim, T0 + 60 * MIN, technician);
    expect(w.events(id).filter((e) => e.text.startsWith('Needs another look'))).toHaveLength(1);
    expect(w.audits.filter((a) => a.action === 'workorder.needs_another_look')).toHaveLength(1);
    expect(w.order(orderId).status).toBe('completed');
  });

  it('the technician reopens the same job through the maintenance system, works it again, and the fix is then verified', async () => {
    const { w, sim, id, orderId, externalId } = await completed();
    await w.list(sim, T0 + 40 * MIN);

    w.at(T0 + 41 * MIN);
    const reopened = await w.workOrders.act(technician, orderId, { type: 'reopen' });
    expect(reopened).toMatchObject({ id: orderId, status: 'in_progress', completedAt: null, followUp: { state: 'reopened', reopenedBy: 'Demo technician', count: 1 } });
    const held = (await w.mock.get(externalId))!;
    expect(held).toMatchObject({ status: 'in_progress', completedAt: null });
    expect(held.notes.at(-1)!.body).toMatch(/^Reopened: readings still out of limits after the fix \(Walk-In Freezer: /);
    expect(statusEvents(w, id).at(-1)).toBe(`Demo technician: ${REOPENED_EVENT}`);
    expect(w.audits.at(-1)).toMatchObject({ action: 'workorder.reopen', actorUserId: 'user-demo-technician', detail: { from: 'completed', to: 'in_progress', sessionId: technician.id } });

    // The office still reads "still out of limits", now with the job in progress again.
    let view = (await w.list(sim, T0 + 42 * MIN)).incidents[0];
    expect(view).toMatchObject({ status: 'in_progress', verification: { state: 'still-out-of-limits' }, workOrder: { status: 'in_progress', followUp: { state: 'reopened' } } });

    // Second fix; this time the fault really is repaired.
    w.at(T0 + 50 * MIN);
    await w.workOrders.act(technician, orderId, { type: 'note', body: 'Replaced the contactor' });
    expect((await w.workOrders.act(technician, orderId, { type: 'complete' })).status).toBe('completed');
    const repaired: SimulationState = { 'refrigeration-loss': { ...sim['refrigeration-loss']!, endedAt: T0 + 51 * MIN } };
    view = (await w.list(repaired, T0 + 80 * MIN)).incidents[0];
    expect(view).toMatchObject({ status: 'resolved', resolution: { how: 'verified' }, verification: { state: 'verified' } });
    expect(w.order(orderId)).toMatchObject({ status: 'completed', followUp: { state: 'reopened' } });
  });

  it('a second fix that does not hold is flagged again — once per completion', async () => {
    const { w, sim, orderId } = await completed();
    await w.list(sim, T0 + 40 * MIN);
    w.at(T0 + 41 * MIN);
    await w.workOrders.act(technician, orderId, { type: 'reopen' });
    w.at(T0 + 45 * MIN);
    await w.workOrders.act(technician, orderId, { type: 'complete' });
    await w.list(sim, T0 + 50 * MIN);
    expect(w.order(orderId).followUp).toMatchObject({ state: 'reopened', count: 1 });
    await w.list(sim, T0 + 45 * MIN + VERIFY_GRACE_MS + MIN);
    expect(w.order(orderId)).toMatchObject({ status: 'completed', followUp: { state: 'needs-another-look', count: 2, completedAt: new Date(T0 + 45 * MIN).toISOString() } });
  });

  it('only the flagged job of that technician can be reopened, and only from completed', async () => {
    const { w, sim, orderId } = await completed();
    // Completed but not flagged: completed stays final.
    w.at(T0 + 13 * MIN);
    await expect(w.workOrders.act(technician, orderId, { type: 'reopen' })).rejects.toMatchObject({ status: 409 });
    await expect(w.workOrders.act(technician, orderId, { type: 'start' })).rejects.toMatchObject({ status: 409 });
    await w.list(sim, T0 + 40 * MIN);
    await expect(w.workOrders.act(otherTech, orderId, { type: 'reopen' })).rejects.toMatchObject({ status: 403 });
    await expect(w.workOrders.act(viewer, orderId, { type: 'reopen' })).rejects.toMatchObject({ status: 403 });
    // A flagged job still takes no other change while it is completed.
    await expect(w.workOrders.act(technician, orderId, { type: 'note', body: 'late' })).rejects.toMatchObject({ status: 409 });
    await expect(w.workOrders.act(technician, orderId, { type: 'complete' })).rejects.toMatchObject({ status: 409 });
    // A manager may reopen it on the technician's behalf.
    w.at(T0 + 41 * MIN);
    expect((await w.workOrders.act(manager, orderId, { type: 'reopen' })).status).toBe('in_progress');
    // …and a job in progress cannot be "reopened".
    await expect(w.workOrders.act(technician, orderId, { type: 'reopen' })).rejects.toMatchObject({ status: 409 });
  });

  it('the readings returning inside limits before anyone reopens it withdraws the mark: the first fix stands, verified', async () => {
    const { w, sim, id, orderId } = await completed();
    await w.list(sim, T0 + 40 * MIN);
    expect(w.order(orderId).followUp).toMatchObject({ state: 'needs-another-look' });
    const repaired: SimulationState = { 'refrigeration-loss': { ...sim['refrigeration-loss']!, endedAt: T0 + 45 * MIN } };
    const view = (await w.list(repaired, T0 + 70 * MIN)).incidents[0];
    expect(view).toMatchObject({ status: 'resolved', resolution: { how: 'verified' }, workOrder: { status: 'completed', followUp: { state: 'cleared' } } });
    expect(w.events(id).at(-1)).toMatchObject({ actor: RULE_ACTOR, text: 'No second look needed — the readings returned inside limits.' });
    await expect(w.workOrders.act(technician, orderId, { type: 'reopen' })).rejects.toMatchObject({ status: 409 });
  });

  it('a maintenance system that cannot reopen a finished job gets a linked follow-up job instead', async () => {
    const noReopen = (real: MaintenanceConnector): MaintenanceConnector => ({ ...real, reopenWorkOrder: undefined });
    const { w, sim, id, orderId, externalId } = await completed({ connector: noReopen });
    await w.list(sim, T0 + 40 * MIN);
    w.at(T0 + 41 * MIN);
    const followUp = await w.workOrders.act(technician, orderId, { type: 'reopen' });
    expect(followUp.id).not.toBe(orderId);
    expect(followUp).toMatchObject({ status: 'requested', incidentId: id, title: 'Follow-up: Fix the freezer', assignee: { userId: 'user-demo-technician' }, followUp: { state: 'reopened' } });
    expect(followUp.description).toContain(`FOLLOW-UP of ${externalId}`);
    // The first job stays completed and points at its follow-up; the incident now follows the new job.
    expect(w.order(orderId)).toMatchObject({ status: 'completed', followUp: { state: 'reopened', followUpWorkOrderId: followUp.id } });
    expect(w.incident(id).workOrderId).toBe(followUp.id);
    const view = (await w.list(sim, T0 + 42 * MIN)).incidents[0];
    expect(view).toMatchObject({ status: 'dispatched', workOrder: { id: followUp.id, status: 'requested' } });
    expect(w.events(id).some((e) => e.text.startsWith('Follow-up work order DM-'))).toBe(true);
    expect((await w.workOrders.list(technician)).map((o) => o.id).sort()).toEqual([orderId, followUp.id].sort());
  });

  it('the technician’s own screens trigger the check — when, and only when, they can see the incident’s simulation', async () => {
    const { w, sim, orderId } = await completed();
    const after = T0 + 40 * MIN;
    expect(followUpDue(w.order(orderId), T0 + 20 * MIN)).toBe(false); // still inside the verification period
    expect(followUpDue(w.order(orderId), after)).toBe(true);

    // A phone that does not carry the simulation: the check runs, finds nothing of theirs, changes nothing.
    expect(await refreshFollowUps(w.incidents, technician, await w.workOrders.list(technician), w.ctx({}, after))).toBe(true);
    expect(w.order(orderId).followUp ?? null).toBeNull();

    // The browser in which the fault is simulated.
    expect(await refreshFollowUps(w.incidents, technician, await w.workOrders.list(technician), w.ctx(sim, after))).toBe(true);
    expect(w.order(orderId).followUp).toMatchObject({ state: 'needs-another-look' });
    expect(followUpDue(w.order(orderId), after)).toBe(true); // it may still have to be withdrawn
    expect(followUpDue({ ...w.order(orderId), followUp: { ...w.order(orderId).followUp!, state: 'reopened' }, status: 'in_progress' }, after)).toBe(false);
  });
});

// ─── 7. Clearing and purging test data ───────────────────────────────────────

describe('removing test data', () => {
  /** A stored incident of REAL alarms (scope '') with a job in the stand-in system — which must survive everything below. */
  async function realIncident(w: World2, at: number, status: WorkOrderStatus = 'completed') {
    const iso = new Date(at).toISOString();
    const held = await w.mock.create({ tenantId: 'tenant-demo', buildingId: westlake.id, incidentId: 'inc-real', title: 'Real boiler fault', description: '', priority: 'high', affectedEquipmentIds: [], requestedBy: 'Demo manager' });
    const template = [...w.store.incidents.values()][0];
    // Closed, so that listing (which brings open incidents in line with the alarms) has no reason of its own to touch it.
    const record: IncidentRecord = { ...structuredClone(template), id: 'inc-real', scope: '', title: 'Real boiler fault', status: 'closed', closedAt: iso, workOrderId: 'wo-real', updatedAt: iso, openedAt: iso };
    w.store.incidents.set(record.id, record);
    w.store.events.push({ id: 'evt-real', incidentId: 'inc-real', tenantId: 'tenant-demo', at: iso, type: 'opened', actor: 'system', text: 'Incident opened from 1 alarm.' });
    const order: WorkOrder = {
      id: 'wo-real', tenantId: 'tenant-demo', buildingId: westlake.id, incidentId: 'inc-real', externalSystem: MOCK_SYSTEM, externalId: held.id, externalUrl: null,
      title: 'Real boiler fault', description: '', priority: 'high', status, assignee: { userId: 'user-demo-technician', name: 'Demo technician', externalId: 'user-demo-technician' },
      eta: null, notes: [], attachments: [], labourHours: null, createdAt: iso, updatedAt: iso, completedAt: status === 'completed' ? iso : null, syncedAt: iso,
    };
    w.store.orders.set(order.id, order);
    return { externalId: held.id };
  }
  const assertRealUntouched = async (w: World2, externalId: string) => {
    expect(w.store.incidents.has('inc-real')).toBe(true);
    expect(w.incident('inc-real').workOrderId).toBe('wo-real');
    expect(w.store.orders.has('wo-real')).toBe(true);
    expect(await w.mock.get(externalId)).not.toBeNull();
    expect(w.events('inc-real')).toHaveLength(1);
  };

  it('"Reset all": the visitor’s simulated incidents and their test work orders go; real ones and other visitors’ stay', async () => {
    const { w, sim, id, orderId, externalId } = await completed();
    const real = await realIncident(w, T0);
    const other = startScenario({}, 'power-loss', T0);
    const [theirs] = (await w.list(other, T0 + 13 * MIN)).incidents;
    const scope = w.incident(id).scope;
    expect(scope).not.toBe('');

    // Needs the simulator permission; an empty or shared scope removes nothing.
    await expect(w.incidents.removeSimulated(technician, [scope])).rejects.toMatchObject({ status: 403 });
    await expect(w.incidents.removeSimulated(manager, [scope])).rejects.toMatchObject({ status: 403 });
    expect(await w.incidents.removeSimulated(admin, [])).toEqual({ incidents: 0, workOrders: 0 });
    expect(await w.incidents.removeSimulated(admin, [''])).toEqual({ incidents: 0, workOrders: 0 });
    expect(w.store.incidents.has(id)).toBe(true);

    expect(await w.incidents.removeSimulated(admin, [scope, '', 'no-such-run'])).toEqual({ incidents: 1, workOrders: 1 });
    expect(w.store.incidents.has(id)).toBe(false);
    expect(w.store.orders.has(orderId)).toBe(false);
    expect(await w.mock.get(externalId)).toBeNull();
    expect(w.events(id)).toEqual([]);
    expect(await w.workOrders.list(technician)).toMatchObject([{ id: 'wo-real' }]);
    expect(w.audits.at(-1)).toMatchObject({ action: 'simulator.test_data_clear', actorUserId: 'user-demo-admin', detail: { incidents: 1, workOrders: 1 } });

    await assertRealUntouched(w, real.externalId);
    expect(w.store.incidents.has(theirs.id)).toBe(true);
    expect(sim).toBeTruthy();
  });

  it('a simulated incident whose job is in a REAL maintenance system is left alone', async () => {
    const { w, id, orderId, externalId } = await completed();
    w.store.orders.get(orderId)!.externalSystem = 'generic-rest';
    expect(await w.incidents.removeSimulated(admin, [w.incident(id).scope])).toEqual({ incidents: 0, workOrders: 0 });
    expect(w.store.incidents.has(id)).toBe(true);
    expect(w.store.orders.has(orderId)).toBe(true);
    expect(await w.mock.get(externalId)).not.toBeNull();
    expect((await w.workOrders.clearCompletedTestJobs(admin)).removed).toBe(0);
    expect((await w.incidents.purgeExpired('tenant-demo', T0 + 30 * DAY)).incidents).toBe(0);
  });

  it('retention: simulated incidents and their test jobs are purged once older than the simulated-data retention; never real ones', async () => {
    const { w, id, orderId, externalId } = await completed();
    const real = await realIncident(w, T0);

    expect(await w.incidents.purgeExpired('tenant-demo', T0 + SIMULATED_RETENTION_MS - HOUR)).toEqual({ incidents: 0, workOrders: 0 });
    expect(w.store.incidents.has(id)).toBe(true);
    // Another organisation's purge never reaches this one.
    expect(await w.incidents.purgeExpired('tenant-other', T0 + 30 * DAY)).toEqual({ incidents: 0, workOrders: 0 });

    expect(await w.incidents.purgeExpired('tenant-demo', T0 + SIMULATED_RETENTION_MS + HOUR)).toEqual({ incidents: 1, workOrders: 1 });
    expect(w.store.incidents.has(id)).toBe(false);
    expect(w.store.orders.has(orderId)).toBe(false);
    expect(await w.mock.get(externalId)).toBeNull();
    expect(w.audits.at(-1)).toMatchObject({ action: 'simulator.test_data_purge', actorUserId: null, actorLabel: 'Twin (test-data retention)', detail: { incidents: 1, workOrders: 1 } });

    // Years later the real incident, its job and its row in the maintenance system are still there.
    expect(await w.incidents.purgeExpired('tenant-demo', T0 + 400 * DAY)).toEqual({ incidents: 0, workOrders: 0 });
    await assertRealUntouched(w, real.externalId);
  });

  it('"Clear completed test jobs": administrators only; finished jobs of simulated incidents go, open ones and real ones stay', async () => {
    const { w, sim, id, orderId, externalId } = await completed();
    const real = await realIncident(w, T0, 'completed');
    // A second simulated incident whose job is still being worked.
    const more = startScenario(sim, 'power-loss', T0);
    const open = (await w.list(more, T0 + 13 * MIN)).incidents.find((i) => i.id !== id)!;
    const openDetail = await w.incidents.dispatch(manager, open.id, { ...dispatchInput, title: 'Restore power' }, w.ctx(more, T0 + 14 * MIN));
    w.at(T0 + 15 * MIN);
    await w.workOrders.act(technician, openDetail.workOrderId!, { type: 'start' });

    for (const s of [manager, technician, viewer]) await expect(w.workOrders.clearCompletedTestJobs(s)).rejects.toMatchObject({ status: 403 });
    await expect(w.workOrders.clearCompletedTestJobs(null)).rejects.toMatchObject({ status: 401 });
    expect(w.store.orders.has(orderId)).toBe(true);

    expect(await w.workOrders.clearCompletedTestJobs(admin)).toEqual({ removed: 1 });
    expect(w.store.orders.has(orderId)).toBe(false);
    expect(await w.mock.get(externalId)).toBeNull();
    expect(w.incident(id).workOrderId).toBeNull(); // the simulated incident stays, without its job
    expect(w.store.orders.get(openDetail.workOrderId!)!.status).toBe('in_progress');
    expect(await w.mock.get(openDetail.workOrder!.externalId!)).not.toBeNull();
    await assertRealUntouched(w, real.externalId);
    expect(w.audits.at(-1)).toMatchObject({ action: 'workorder.test_clear', actorUserId: 'user-demo-admin', detail: { removed: 1 } });
    expect(await w.workOrders.clearCompletedTestJobs(admin)).toEqual({ removed: 0 });
  });
});

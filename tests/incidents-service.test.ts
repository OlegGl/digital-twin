/**
 * Incidents end to end on in-memory stores: lifecycle, auto-resolve, reopen,
 * scope isolation, no effect on alerts, the fallback when the store is down,
 * dispatch → technician → verification, and who may do what.
 */
import { describe, expect, it } from 'vitest';
import { INCIDENTS_DEGRADED } from '@/lib/incidents/serviceCore';
import { startScenario, stopScenario } from '@/lib/monitoring/scenarios';
import type { SimulationState } from '@/lib/monitoring/types';
import { HOUR, MIN, westlake } from './helpers';
import { sessionOf, world } from './incidents-helpers';
import { harness } from './service-harness';

const T0 = Date.UTC(2026, 5, 10, 18, 0, 0);
const admin = sessionOf('admin');
const manager = sessionOf('manager');
const technician = sessionOf('technician');
const otherTech = sessionOf('technician', 'user-other-technician');
const viewer = sessionOf('viewer');

const dispatchInput = { title: 'Fix the freezer', description: 'Compressor rack tripped', priority: 'high' as const, assigneeUserId: 'user-demo-technician' };

describe('incident lifecycle', () => {
  it('a fault opens one incident; listing again changes nothing; the fault ending resolves it', async () => {
    const w = world(westlake);
    let sim = startScenario({}, 'refrigeration-loss', T0);
    const first = await w.list(sim, T0 + 5 * MIN);
    expect(first.incidents).toHaveLength(1);
    expect(first.openCount).toBe(1);
    const inc = first.incidents[0];
    expect(inc).toMatchObject({ status: 'open', severity: 'critical', simulated: true, kind: 'reactive', alertCount: 1, activeAlertCount: 1, readOnly: false, workOrder: null });
    expect(inc.scope).toBe(sim['refrigeration-loss']!.runId);
    expect(inc.probableCause?.sensorId).toBe('w22-wfm-f1-hvac-9');
    expect(inc.probableCause?.equipmentName).toBe('Refrigeration Racks A/B');
    expect(inc.affectedStructures.map((s) => s.id)).toEqual(['wfm']);
    expect(inc.affectedFloors.map((f) => f.id)).toEqual(['w22-f1']);
    expect(inc.systemTypes).toEqual(['HVAC']);
    expect(inc.affectedEquipmentIds).toContain('w22-hvac-wf-rack');

    const writes = w.store.writes;
    const again = await w.list(sim, T0 + 6 * MIN);
    expect(again.incidents.map((i) => i.id)).toEqual([inc.id]);
    expect(w.store.writes).toBe(writes);

    sim = stopScenario(sim, 'refrigeration-loss', T0 + 20 * MIN);
    const after = await w.list(sim, T0 + 40 * MIN);
    expect(after.openCount).toBe(0);
    expect(after.incidents[0]).toMatchObject({ id: inc.id, status: 'resolved', activeAlertCount: 0 });
    expect(after.incidents[0].resolution).toMatchObject({ how: 'readings' });

    const detail = await w.incidents.get(admin, inc.id, w.ctx(sim, T0 + 41 * MIN));
    expect(detail?.timeline.map((t) => t.text).join('\n')).toMatch(/Incident opened from 1 alarm[\s\S]*Readings are back inside limits/);
    expect(detail?.timeline.every((t) => t.test)).toBe(true);
  });

  it('the same fault on the same point within a day reopens the incident; an incident never mixes scopes', async () => {
    const w = world(westlake);
    // A fault in the building's own data (not the requester's simulator): scope ''.
    w.h.state.hidden = { 'water-leak': { startedAt: T0 - 90 * MIN } };
    const opened = await w.list({}, T0);
    expect(opened.incidents).toHaveLength(1);
    expect(opened.incidents[0]).toMatchObject({ scope: '', simulated: false, status: 'open' });
    const id = opened.incidents[0].id;

    w.h.state.hidden = { 'water-leak': { startedAt: T0 - 90 * MIN, endedAt: T0 + 10 * MIN } };
    const cleared = await w.list({}, T0 + 2 * HOUR);
    expect(cleared.incidents[0]).toMatchObject({ id, status: 'resolved' });

    w.h.state.hidden = { 'water-leak': { startedAt: T0 + 4 * HOUR } };
    const back = await w.list({}, T0 + 6 * HOUR);
    expect(back.incidents).toHaveLength(1);
    expect(back.incidents[0]).toMatchObject({ id, status: 'open' });
    expect(back.incidents[0].alertCount).toBeGreaterThanOrEqual(2);
    const detail = await w.incidents.get(admin, id, w.ctx({}, T0 + 6 * HOUR));
    expect(detail?.timeline.some((t) => t.text.startsWith('Reopened'))).toBe(true);
  });

  it('follows the transitions: investigate, close; a closed incident is final and its alarm opens no other', async () => {
    const w = world(westlake);
    const sim = startScenario({}, 'gas-leak', T0);
    const [inc] = (await w.list(sim, T0 + 5 * MIN)).incidents;
    const ctx = () => w.ctx(sim, T0 + 6 * MIN);
    expect((await w.incidents.update(manager, inc.id, { status: 'investigating', note: 'Sent the duty engineer' }, ctx())).status).toBe('investigating');
    await expect(w.incidents.update(manager, inc.id, { status: 'in_progress' }, ctx())).rejects.toMatchObject({ status: 409 });
    await expect(w.incidents.update(manager, inc.id, { status: 'resolved' }, ctx())).rejects.toMatchObject({ status: 409 }); // the alarm is still present
    const closed = await w.incidents.update(manager, inc.id, { status: 'closed', title: 'Gas smell in the kitchen' }, ctx());
    expect(closed).toMatchObject({ status: 'closed', title: 'Gas smell in the kitchen' });
    expect(closed.closedAt).toBeTruthy();
    await expect(w.incidents.update(manager, inc.id, { status: 'open' }, ctx())).rejects.toMatchObject({ status: 409 });

    const later = await w.list(sim, T0 + 30 * MIN);
    expect(later.incidents.map((i) => [i.id, i.status])).toEqual([[inc.id, 'closed']]);
    expect(w.audits.map((a) => a.action)).toEqual(['incident.update', 'incident.close']);
    expect(closed.timeline.map((t) => t.text)).toEqual(expect.arrayContaining(['Sent the duty engineer', 'Status: open → investigating.', 'Status: investigating → closed.']));
  });
});

describe('scope and alerts', () => {
  it('each visitor sees only the incidents of their own simulated faults', async () => {
    const w = world(westlake);
    const alice = startScenario({}, 'power-loss', T0);
    const bob = startScenario({}, 'gas-leak', T0);
    const a = await w.list(alice, T0 + 5 * MIN);
    const b = await w.list(bob, T0 + 5 * MIN);
    const nobody = await w.list({}, T0 + 5 * MIN);
    expect(a.incidents).toHaveLength(1);
    expect(b.incidents).toHaveLength(1);
    expect(a.incidents[0].id).not.toBe(b.incidents[0].id);
    expect(a.incidents[0].probableCause?.sensorId).toBe('w22-rtl-f301-elec-2');
    expect(b.incidents[0].probableCause?.sensorId).toBe('w22-htl-f101-gas-1');
    expect(nobody.incidents).toHaveLength(0);
    // …and cannot open each other's by id.
    expect(await w.incidents.get(admin, a.incidents[0].id, w.ctx(bob, T0 + 5 * MIN))).toBeNull();
    expect(await w.incidents.get(admin, a.incidents[0].id, w.ctx(alice, T0 + 5 * MIN))).not.toBeNull();
    // Two visitors running the SAME scenario in the same slot share alert ids but not incidents.
    const carol = startScenario({}, 'power-loss', T0);
    const c = await w.list(carol, T0 + 5 * MIN);
    expect(c.incidents).toHaveLength(1);
    expect(c.incidents[0].id).not.toBe(a.incidents[0].id);
    expect(c.incidents[0].alertIds).toEqual(a.incidents[0].alertIds);
  });

  it('another tenant sees nothing', async () => {
    const w = world(westlake);
    w.h.state.hidden = { 'water-leak': { startedAt: T0 - 90 * MIN } };
    expect((await w.list({}, T0)).incidents).toHaveLength(1);
    const stranger = sessionOf('admin', 'user-x', 'tenant-other');
    const theirs = await w.list({}, T0 + MIN, stranger);
    expect(theirs.incidents).toHaveLength(1); // their own incident of the shared building data…
    expect(theirs.incidents[0].id).not.toBe([...w.store.incidents.values()].find((r) => r.tenantId === 'tenant-demo')!.id); // …never ours
  });

  it('incidents do not change what the alerts API returns', async () => {
    const sims: SimulationState[] = [startScenario({}, 'chiller-degradation', T0), startScenario(startScenario({}, 'power-loss', T0), 'fire-alarm', T0)];
    for (const sim of sims) {
      const plain = harness(westlake);
      const w = world(westlake);
      for (const at of [T0 + 5 * MIN, T0 + 10 * MIN]) {
        const expected = await plain.alerts(sim, at);
        await w.list(sim, at);
        const withIncidents = await w.h.alerts(sim, at);
        expect(withIncidents).toEqual(expected);
      }
      const stopped = Object.fromEntries(Object.entries(sim).map(([k, v]) => [k, { ...v!, endedAt: T0 + 12 * MIN }])) as SimulationState;
      const expected = await plain.alerts(stopped, T0 + 30 * MIN);
      await w.list(stopped, T0 + 30 * MIN);
      expect(await w.h.alerts(stopped, T0 + 30 * MIN)).toEqual(expected);
      expect(w.h.store.writes).toBe(plain.store.writes);
    }
  });
});

describe('when the incident store is unavailable', () => {
  it('serves a computed, read-only grouping with the same ids, and refuses changes', async () => {
    const w = world(westlake);
    const sim = startScenario(startScenario({}, 'power-loss', T0), 'gas-leak', T0);
    const stored = await w.list(sim, T0 + 5 * MIN);
    w.store.failing = true;
    const computed = await w.list(sim, T0 + 6 * MIN);
    expect(computed.degraded).toBe(INCIDENTS_DEGRADED);
    expect(computed.incidents.map((i) => i.id).sort()).toEqual(stored.incidents.map((i) => i.id).sort());
    expect(computed.incidents.every((i) => i.readOnly && i.status === 'open')).toBe(true);
    const id = computed.incidents[0].id;
    const detail = await w.incidents.get(admin, id, w.ctx(sim, T0 + 6 * MIN), westlake.id);
    expect(detail).toMatchObject({ id, readOnly: true });
    expect(detail!.alerts).toHaveLength(1);
    await expect(w.incidents.update(admin, id, { status: 'investigating' }, w.ctx(sim, T0 + 6 * MIN))).rejects.toMatchObject({ status: 404 });
    await expect(w.incidents.dispatch(admin, id, dispatchInput, w.ctx(sim, T0 + 6 * MIN))).rejects.toMatchObject({ status: 404 });
    // Alerts themselves are untouched by the incident store being down.
    expect((await w.h.alerts(sim, T0 + 6 * MIN)).degraded).toBeUndefined();
  });
});

describe('dispatch → technician → verification', () => {
  async function dispatched() {
    const w = world(westlake);
    const sim = startScenario({}, 'refrigeration-loss', T0);
    const [inc] = (await w.list(sim, T0 + 5 * MIN)).incidents;
    const detail = await w.incidents.dispatch(manager, inc.id, dispatchInput, w.ctx(sim, T0 + 6 * MIN), 'https://twin.example');
    return { w, sim, id: inc.id, detail, orderId: detail.workOrderId! };
  }

  it('prefills the work order from the incident', async () => {
    const w = world(westlake);
    const sim = startScenario({}, 'refrigeration-loss', T0);
    const [inc] = (await w.list(sim, T0 + 5 * MIN)).incidents;
    const detail = (await w.incidents.get(manager, inc.id, w.ctx(sim, T0 + 5 * MIN)))!;
    expect(detail.dispatchDraft.title).toBe(inc.title);
    expect(detail.dispatchDraft.priority).toBe('high');
    expect(detail.dispatchDraft.location).toBe('Whole Foods Market · Refrigeration Racks A/B');
    expect(detail.dispatchDraft.description).toContain('Probable cause:');
    expect(detail.dispatchDraft.description).toContain('What the readings show:');
    expect(detail.dispatchDraft.description).toContain('TEST DATA');
    expect(detail.runbook.length).toBeGreaterThan(2);
    expect(detail.equipment.map((e) => [e.id, e.role])).toContainEqual(['w22-hvac-wf-rack', 'source']);
    expect((await w.workOrders.technicians(manager)).map((t) => t.id)).toContain('user-demo-technician');
  });

  it('sends it to the maintenance system and links it', async () => {
    const { w, detail, id, orderId } = await dispatched();
    expect(detail.status).toBe('dispatched');
    expect(detail.workOrder).toMatchObject({ status: 'requested', priority: 'high', systemLabel: 'Demo Maintenance', test: true, assignee: { userId: 'user-demo-technician', name: 'Demo technician' } });
    expect(detail.workOrder!.externalId).toMatch(/^DM-[0-9A-F]{8}$/);
    expect(detail.workOrder!.externalUrl).toBe(`/tech/demo-maintenance?wo=${detail.workOrder!.externalId}`);
    const held = await w.mock.get(detail.workOrder!.externalId!);
    expect(held).toMatchObject({ title: 'Fix the freezer', requestedBy: 'Demo manager', twinUrl: `https://twin.example/alerts?incident=${id}`, assigneeId: 'user-demo-technician' });
    expect(detail.timeline.some((t) => t.kind === 'workorder' && t.text.includes('sent to Demo Maintenance for Demo technician'))).toBe(true);
    expect(w.audits.map((a) => a.action)).toEqual(['workorder.dispatch', 'incident.dispatch']);
    await expect(w.incidents.dispatch(manager, id, dispatchInput, w.ctx({}, T0 + 7 * MIN))).rejects.toMatchObject({ status: 404 }); // not this requester's simulation
    expect(orderId).toBeTruthy();
  });

  it('refuses a second work order while one is under way, and an assignee who is not a technician here', async () => {
    const { w, sim, id } = await dispatched();
    await expect(w.incidents.dispatch(manager, id, dispatchInput, w.ctx(sim, T0 + 7 * MIN))).rejects.toMatchObject({ status: 409 });
    const w2 = world(westlake);
    const [inc] = (await w2.list(sim, T0 + 5 * MIN)).incidents;
    await expect(w2.incidents.dispatch(manager, inc.id, { ...dispatchInput, assigneeUserId: 'user-demo-admin' }, w2.ctx(sim, T0 + 6 * MIN))).rejects.toMatchObject({ status: 400 });
  });

  it('the technician accepts, sets an ETA, works, notes, completes; the incident follows and is verified by readings', async () => {
    const { w, id, orderId } = await dispatched();
    // The run the incident belongs to.
    const scope = w.store.incidents.get(id)!.scope;
    let sim: SimulationState = { 'refrigeration-loss': { startedAt: T0 - 80 * MIN, runId: scope } };

    w.ctx(sim, T0 + 8 * MIN);
    expect((await w.workOrders.act(technician, orderId, { type: 'accept' })).status).toBe('assigned');
    const eta = new Date(T0 + 2 * HOUR).toISOString();
    expect((await w.workOrders.act(technician, orderId, { type: 'eta', eta })).eta).toBe(eta);
    w.ctx(sim, T0 + 10 * MIN);
    expect((await w.workOrders.act(technician, orderId, { type: 'start' })).status).toBe('in_progress');
    await w.workOrders.act(technician, orderId, { type: 'note', body: 'Compressor 2 tripped on high head pressure. Reset and cleaned the condenser.' });
    await w.workOrders.act(technician, orderId, { type: 'hours', hours: 1.5 });
    await w.workOrders.act(technician, orderId, { type: 'parts', parts: 'Contactor 40 A' });
    await w.workOrders.act(technician, orderId, { type: 'photo', name: 'rack.jpg', contentType: 'image/jpeg', sizeBytes: 12345 });

    let view = (await w.list(sim, T0 + 11 * MIN)).incidents[0];
    expect(view.status).toBe('in_progress');
    expect(view.workOrder).toMatchObject({ status: 'in_progress', eta, labourHours: 1.5, attachmentCount: 1 });
    expect(view.workOrder!.latestNotes.map((n) => n.body)).toEqual(['Compressor 2 tripped on high head pressure. Reset and cleaned the condenser.', 'Parts used: Contactor 40 A']);
    expect(view.verification).toBeNull();

    w.ctx(sim, T0 + 12 * MIN);
    expect((await w.workOrders.act(technician, orderId, { type: 'complete' })).status).toBe('completed');
    view = (await w.list(sim, T0 + 13 * MIN)).incidents[0];
    expect(view.status).toBe('in_progress');
    expect(view.verification).toMatchObject({ state: 'verifying' });
    view = (await w.list(sim, T0 + 40 * MIN)).incidents[0];
    expect(view.verification).toMatchObject({ state: 'still-out-of-limits', text: 'Still out of limits after the fix' });

    // The fault is repaired: readings return to normal → resolved, verified.
    sim = { 'refrigeration-loss': { ...sim['refrigeration-loss']!, endedAt: T0 + 45 * MIN } };
    view = (await w.list(sim, T0 + 70 * MIN)).incidents[0];
    expect(view.status).toBe('resolved');
    expect(view.resolution).toMatchObject({ how: 'verified', at: new Date(T0 + 70 * MIN).toISOString() });
    expect(view.verification).toMatchObject({ state: 'verified' });

    const detail = (await w.incidents.get(manager, id, w.ctx(sim, T0 + 71 * MIN)))!;
    const texts = detail.timeline.map((t) => t.text);
    expect(texts).toEqual(expect.arrayContaining(['Work order accepted', `Expected fix time set: {time:${eta}}`, 'Work started', 'Work completed', 'Labour logged: 1.5 h in total']));
    expect(detail.timeline.filter((t) => t.kind === 'technician-note').map((t) => t.actor)).toEqual(['Demo technician', 'Demo technician']);
    expect(detail.workOrderDetail?.attachments).toMatchObject([{ name: 'rack.jpg', contentType: 'image/jpeg', sizeBytes: 12345, url: null }]);
    await expect(w.workOrders.act(technician, orderId, { type: 'note', body: 'late' })).rejects.toMatchObject({ status: 409 });
  });

  it('readings back to normal while the work order is open: not resolved until the job is completed', async () => {
    const { w, id, orderId } = await dispatched();
    const scope = w.store.incidents.get(id)!.scope;
    const sim: SimulationState = { 'refrigeration-loss': { startedAt: T0 - 80 * MIN, endedAt: T0 + 10 * MIN, runId: scope } };
    let view = (await w.list(sim, T0 + 40 * MIN)).incidents[0];
    expect(view.status).toBe('dispatched');
    expect(view.verification).toMatchObject({ state: 'readings-normal' });
    w.ctx(sim, T0 + 41 * MIN);
    await w.workOrders.act(technician, orderId, { type: 'start' });
    await w.workOrders.act(technician, orderId, { type: 'complete' });
    view = (await w.list(sim, T0 + 42 * MIN)).incidents[0];
    expect(view).toMatchObject({ status: 'resolved', resolution: { how: 'verified' } });
  });
});

describe('who may do what', () => {
  async function setup() {
    const w = world(westlake);
    const sim = startScenario({}, 'power-loss', T0);
    const [inc] = (await w.list(sim, T0 + 5 * MIN)).incidents;
    return { w, sim, id: inc.id };
  }

  it('everyone signed in may read; nobody without a session', async () => {
    const { w, sim, id } = await setup();
    for (const s of [admin, manager, technician, viewer]) {
      expect((await w.list(sim, T0 + 6 * MIN, s)).incidents).toHaveLength(1);
      expect(await w.incidents.get(s, id, w.ctx(sim, T0 + 6 * MIN))).not.toBeNull();
    }
    await expect(w.incidents.list(null, westlake.id, w.ctx(sim, T0 + 6 * MIN))).rejects.toMatchObject({ status: 401 });
  });

  it('admin and property manager manage and dispatch; technician and viewer do not', async () => {
    const { w, sim, id } = await setup();
    const ctx = () => w.ctx(sim, T0 + 6 * MIN);
    for (const s of [technician, viewer]) {
      await expect(w.incidents.update(s, id, { note: 'x' }, ctx())).rejects.toMatchObject({ status: 403 });
      await expect(w.incidents.dispatch(s, id, dispatchInput, ctx())).rejects.toMatchObject({ status: 403 });
      await expect(w.workOrders.technicians(s)).rejects.toMatchObject({ status: 403 });
    }
    expect((await w.incidents.update(manager, id, { note: 'Tenant informed' }, ctx())).timeline.some((t) => t.text === 'Tenant informed')).toBe(true);
    expect((await w.incidents.dispatch(admin, id, dispatchInput, ctx())).workOrder?.status).toBe('requested');
  });

  it('a technician changes only work orders assigned to them; admin and manager any; a viewer none', async () => {
    const { w, sim, id } = await setup();
    const { workOrderId } = await w.incidents.dispatch(manager, id, dispatchInput, w.ctx(sim, T0 + 6 * MIN));
    await expect(w.workOrders.act(otherTech, workOrderId!, { type: 'accept' })).rejects.toMatchObject({ status: 403 });
    await expect(w.workOrders.act(otherTech, workOrderId!, { type: 'note', body: 'not mine' })).rejects.toMatchObject({ status: 403 });
    await expect(w.workOrders.act(viewer, workOrderId!, { type: 'accept' })).rejects.toMatchObject({ status: 403 });
    await expect(w.workOrders.act(null, workOrderId!, { type: 'accept' })).rejects.toMatchObject({ status: 401 });
    expect((await w.workOrders.act(technician, workOrderId!, { type: 'accept' })).status).toBe('assigned');
    expect((await w.workOrders.act(manager, workOrderId!, { type: 'note', body: 'Access via loading dock' })).notes).toHaveLength(1);
    expect((await w.workOrders.act(admin, workOrderId!, { type: 'start' })).status).toBe('in_progress');
    // Lists: a technician always gets their own; a manager may ask for anyone's.
    expect((await w.workOrders.list(technician, {})).map((o) => o.id)).toEqual([workOrderId]);
    expect(await w.workOrders.list(otherTech, { assignee: 'user-demo-technician' })).toEqual([]);
    expect((await w.workOrders.list(manager, { assignee: 'user-demo-technician' })).map((o) => o.id)).toEqual([workOrderId]);
    expect((await w.workOrders.list(manager, { assignee: 'me' })).length).toBe(0);
    // A work order of another tenant does not exist for this one.
    await expect(w.workOrders.get(sessionOf('admin', 'user-x', 'tenant-other'), workOrderId!)).rejects.toMatchObject({ status: 404 });
  });

  it('dollar figures reach only roles that may see money', async () => {
    const { w, sim, id } = await setup();
    const of = async (s: typeof admin) => (await w.list(sim, T0 + 6 * MIN, s)).incidents[0];
    expect((await of(manager)).costEstimate!.expected).toBeGreaterThan(0);
    expect((await of(admin)).costEstimate).toBeTruthy();
    expect('costEstimate' in (await of(technician))).toBe(false);
    expect('costEstimate' in (await of(viewer))).toBe(false);
    const ctx = () => w.ctx(sim, T0 + 6 * MIN);
    expect((await w.incidents.get(manager, id, ctx()))!.costBreakdown).toMatchObject({ kind: 'incident', accruing: true });
    expect('costBreakdown' in (await w.incidents.get(technician, id, ctx()))!).toBe(false);
  });
});

describe('the dollar estimate of an incident', () => {
  it('is computed while the fault is on, stored at most every five minutes, and kept once the fault has cleared', async () => {
    const w = world(westlake);
    let sim = startScenario({}, 'refrigeration-loss', T0);
    const first = (await w.list(sim, T0 + 5 * MIN)).incidents[0];
    const id = first.id;
    expect(first.costEstimate).toMatchObject({ currency: 'USD' });
    expect(first.costEstimate!.low).toBeLessThanOrEqual(first.costEstimate!.expected);
    expect(first.costEstimate!.basis.length).toBeGreaterThan(0);
    expect(w.store.incidents.get(id)!.costEstimate).toEqual(first.costEstimate);
    expect(w.store.costWrites).toBe(1);

    // It accrues: a later reading is higher, but it is not written on every poll.
    const soon = (await w.list(sim, T0 + 7 * MIN)).incidents[0];
    expect(soon.costEstimate!.expected).toBeGreaterThanOrEqual(first.costEstimate!.expected);
    expect(w.store.costWrites).toBe(1);
    const later = (await w.list(sim, T0 + 65 * MIN)).incidents[0];
    expect(later.costEstimate!.expected).toBeGreaterThan(first.costEstimate!.expected);
    expect(w.store.costWrites).toBe(2);
    const stored = structuredClone(w.store.incidents.get(id)!.costEstimate);
    expect(stored).toEqual(later.costEstimate);

    // The detail carries the breakdown the cost component shows.
    const detail = (await w.incidents.get(manager, id, w.ctx(sim, T0 + 66 * MIN)))!;
    expect(detail.costBreakdown!.lines.length).toBeGreaterThan(0);
    expect(detail.costBreakdown!.money).toEqual(detail.costEstimate);

    // Cleared: the last figure stored while the fault was on stays; nothing is recomputed.
    sim = stopScenario(sim, 'refrigeration-loss', T0 + 70 * MIN);
    const done = (await w.list(sim, T0 + 100 * MIN)).incidents[0];
    expect(done.status).toBe('resolved');
    expect(done.costEstimate).toEqual(stored);
    expect(w.store.costWrites).toBe(2);
    expect((await w.incidents.get(manager, id, w.ctx(sim, T0 + 101 * MIN)))!.costBreakdown).toBeNull();
    // An edit by the incident feature never overwrites it.
    await w.incidents.update(manager, id, { note: 'Insurer informed' }, w.ctx(sim, T0 + 102 * MIN));
    expect(w.store.incidents.get(id)!.costEstimate).toEqual(stored);
  });

  it('with the store down the estimate is still shown, and nothing is written', async () => {
    const w = world(westlake);
    const sim = startScenario({}, 'power-loss', T0);
    w.store.failing = true;
    const [inc] = (await w.list(sim, T0 + 5 * MIN)).incidents;
    expect(inc.readOnly).toBe(true);
    expect(inc.costEstimate!.high).toBeGreaterThan(0);
    expect(w.store.costWrites).toBe(0);
  });
});

describe('one visitor, several simulated faults', () => {
  it('related simulated faults share an incident although each scenario run has its own alarm scope', async () => {
    const w = world(westlake);
    // The ballroom first, then the chiller plant that feeds its air handler.
    let sim = startScenario({}, 'hvac-zone-overheat', T0);
    const first = await w.list(sim, T0 + 5 * MIN);
    expect(first.incidents).toHaveLength(1);
    const id = first.incidents[0].id;
    expect(first.incidents[0].probableCause?.sensorId).toBe('w22-htl-f102-hvac-1');

    sim = startScenario(startScenario(sim, 'chiller-degradation', T0 + 6 * MIN), 'gas-leak', T0 + 6 * MIN);
    const second = await w.list(sim, T0 + 10 * MIN);
    expect(second.incidents).toHaveLength(2);
    const plant = second.incidents.find((i) => i.id === id)!;
    expect(plant.alertCount).toBe(2);
    expect(plant.scope).toBe(sim['hvac-zone-overheat']!.runId); // the scope of the alarm that opened it
    expect(plant.probableCause).toMatchObject({ sensorId: 'w22-htl-f119-hvac-1', equipmentName: 'Chiller Plant CH-1/2' });
    expect(plant.probableCause!.reason).toContain('Chiller Plant CH-1/2 feeds AHU-2 Rainier Ballroom');
    expect(plant.title).toMatch(/chiller.*\+ 1 related alarm$/i);
    expect(plant.affectedSensorIds.sort()).toEqual(['w22-htl-f102-hvac-1', 'w22-htl-f119-hvac-1']);
    expect(plant.affectedEquipmentIds).toEqual(expect.arrayContaining(['w22-hvac-ch', 'w22-hvac-ahu2']));
    const members = w.store.incidents.get(id)!.detail.members;
    expect(members.map((m) => m.scope).sort()).toEqual([sim['chiller-degradation']!.runId, sim['hvac-zone-overheat']!.runId].sort());

    // One of the two is repaired: the incident stays open on the other; both repaired: resolved.
    sim = stopScenario(sim, 'chiller-degradation', T0 + 12 * MIN);
    const third = (await w.list(sim, T0 + 40 * MIN)).incidents.find((i) => i.id === id)!;
    expect(third).toMatchObject({ status: 'open', alertCount: 2, activeAlertCount: 1 });
    sim = stopScenario(sim, 'hvac-zone-overheat', T0 + 42 * MIN);
    const last = (await w.list(sim, T0 + 70 * MIN)).incidents.find((i) => i.id === id)!;
    expect(last.status).toBe('resolved');
  });

  it('a real fault and a simulated one never share an incident', async () => {
    const w = world(westlake);
    w.h.state.hidden = { 'chiller-degradation': { startedAt: T0 - 480 * MIN } }; // in the building's own data
    const sim = startScenario({}, 'hvac-zone-overheat', T0); // this visitor's simulation
    const res = await w.list(sim, T0 + 5 * MIN);
    expect(res.incidents).toHaveLength(2);
    expect(res.incidents.map((i) => [i.simulated, i.alertCount]).sort()).toEqual([[false, 1], [true, 1]]);
    // A visitor without the simulation sees only the real one.
    expect((await w.list({}, T0 + 6 * MIN)).incidents.map((i) => i.simulated)).toEqual([false]);
  });
});

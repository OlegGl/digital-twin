/** Saved simulations on the in-memory store: the service's rules, tenant by tenant. */
import { beforeEach, describe, expect, it } from 'vitest';
import { DEMO_TENANT_ID } from '@/lib/platform';
import { NoModelError, createSimulationService, type Caller, type SimulationService } from '@/lib/simulations/service';
import { STARTER_SIMULATIONS } from '@/lib/simulations/starters';
import { MemorySimulationStore } from '@/lib/simulations/store';
import { MAX_RUNS_KEPT, SimulationInputError, type SimulationCreate } from '@/lib/simulations/types';
import { BOILERS_ARIA, BUILDING_ID, FROM_NOW_48H, HOUR, WINTER, building, range } from './simulations-helpers';

const STARTER_KEYS = STARTER_SIMULATIONS.map((s) => s.starterKey);
const demo: Caller = { tenantId: DEMO_TENANT_ID, name: 'Dana Admin' };
const other: Caller = { tenantId: 'tenant-b', name: 'Someone Else' };

let store: MemorySimulationStore;
let service: SimulationService;
let clock: number;
let weatherAsked: number;

beforeEach(() => {
  store = new MemorySimulationStore();
  clock = WINTER;
  weatherAsked = 0;
  let id = 0;
  service = createSimulationService({
    store,
    // Both tenants may see the building here, so that what keeps them apart is the store and nothing else.
    getBuilding: (_tenantId, buildingId) => (buildingId === BUILDING_ID ? building : null),
    getWeather: async () => {
      weatherAsked++;
      return null;
    },
    now: () => clock,
    newId: () => `id-${++id}`,
  });
});

const input = (name = 'Gas off for a morning'): SimulationCreate => ({
  buildingId: BUILDING_ID, name, description: 'What the boilers leave us with',
  window: FROM_NOW_48H,
  items: [{ id: 'g', type: 'utility', utility: 'gas', when: range(2, 6) }, { id: 'b', type: 'equipment', nodeId: BOILERS_ARIA, units: 1 }],
});

describe('the starter simulations', () => {
  it('appear the first time the list is read: the six presets, in their order, as ordinary simulations', async () => {
    const list = await service.list(demo, BUILDING_ID);
    expect(list.map((s) => s.starterKey)).toEqual(STARTER_KEYS);
    expect(list.map((s) => s.name)).toEqual(STARTER_SIMULATIONS.map((s) => s.name));
    expect(list.map((s) => s.description)).toEqual(STARTER_SIMULATIONS.map((s) => s.description));
    for (const s of list) {
      expect(s).toMatchObject({ tenantId: DEMO_TENANT_ID, buildingId: BUILDING_ID, lastRun: null, windowLabel: 'From now, 48 hours' });
      expect(s.includes.length).toBe(s.items.length);
    }
    expect(list[0].includes.map((c) => c.label)).toEqual(['Cold snap: 20–32 °F', '2 boilers out']);
    expect(list[5].includes).toEqual([{ itemId: 'boiler', type: 'control', label: '1 boiler out', when: 'The first night, 8 pm to 8 am' }]);
  });

  it('are added once: reading again adds nothing, and one that was deleted stays deleted', async () => {
    const first = await service.list(demo, BUILDING_ID);
    expect(await service.list(demo, BUILDING_ID)).toEqual(first);
    expect(await service.remove(demo, first[1].id)).toBe(true);
    expect(await service.remove(demo, first[4].id)).toBe(true);
    expect((await service.list(demo, BUILDING_ID)).map((s) => s.starterKey)).toEqual(STARTER_KEYS.filter((_, i) => i !== 1 && i !== 4));
  });

  it('are added once when two requests arrive together', async () => {
    const [a, b, c] = await Promise.all([service.list(demo, BUILDING_ID), service.list(demo, BUILDING_ID), service.list(demo, BUILDING_ID)]);
    for (const list of [a, b, c, await service.list(demo, BUILDING_ID)]) expect(list.map((s) => s.starterKey)).toEqual(STARTER_KEYS);
    expect(store.simulations.size).toBe(6);
    // The store itself: only one of two calls made together adds.
    const fresh = new MemorySimulationStore();
    const record = { ...a[0], id: 'x', tenantId: 't', lastRun: undefined };
    const results = await Promise.all([fresh.seedStarters('t', BUILDING_ID, [record]), fresh.seedStarters('t', BUILDING_ID, [{ ...record, id: 'y' }])]);
    expect(results).toEqual([true, false]);
    expect(fresh.simulations.size).toBe(1);
  });

  it('restore re-adds only the missing ones, as shipped, and leaves an edited starter alone', async () => {
    const list = await service.list(demo, BUILDING_ID);
    await service.update(demo, list[0].id, { name: 'My own cold snap', window: { start: { kind: 'now' }, length: { value: 5, unit: 'days' } }, items: list[0].items });
    await service.remove(demo, list[2].id);
    await service.remove(demo, list[5].id);
    clock += HOUR;

    const restored = await service.restoreStarters(demo, BUILDING_ID);
    expect(restored.restored).toEqual([STARTER_KEYS[2], STARTER_KEYS[5]]);
    expect(restored.simulations).toHaveLength(6);
    expect(restored.simulations.map((s) => s.starterKey).sort()).toEqual([...STARTER_KEYS].sort());
    const edited = restored.simulations.find((s) => s.starterKey === STARTER_KEYS[0])!;
    expect(edited).toMatchObject({ id: list[0].id, name: 'My own cold snap', windowLabel: 'From now, 5 days' });
    const back = restored.simulations.find((s) => s.starterKey === STARTER_KEYS[2])!;
    expect(back.id).not.toBe(list[2].id);
    expect(back).toMatchObject({ name: STARTER_SIMULATIONS[2].name, items: STARTER_SIMULATIONS[2].items, window: STARTER_SIMULATIONS[2].window });
    // Nothing is missing now.
    expect((await service.restoreStarters(demo, BUILDING_ID)).restored).toEqual([]);
    expect(store.simulations.size).toBe(6);
  });

  it('restore on a building never listed adds them all, and the list does not add them again', async () => {
    expect((await service.restoreStarters(demo, BUILDING_ID)).restored).toEqual(STARTER_KEYS);
    expect(await service.list(demo, BUILDING_ID)).toHaveLength(6);
  });

  it('a copy of a starter is not a starter: deleting the original still leaves it to be restored', async () => {
    const list = await service.list(demo, BUILDING_ID);
    const copy = (await service.duplicate(demo, list[3].id))!;
    expect(copy).toMatchObject({ name: 'Six more EV chargers (copy)', starterKey: null, createdBy: 'Dana Admin', lastRun: null, items: list[3].items });
    await service.remove(demo, list[3].id);
    expect((await service.restoreStarters(demo, BUILDING_ID)).restored).toEqual([STARTER_KEYS[3]]);
  });
});

describe('create, read, edit, copy, delete', () => {
  it('saves a simulation and reads it back, with its window and items in words', async () => {
    const created = await service.create(demo, input());
    expect(created).toMatchObject({
      tenantId: DEMO_TENANT_ID, buildingId: BUILDING_ID, name: 'Gas off for a morning', description: 'What the boilers leave us with',
      starterKey: null, createdBy: 'Dana Admin', createdAt: new Date(WINTER).toISOString(), updatedAt: new Date(WINTER).toISOString(), lastRun: null,
      windowLabel: 'From now, 48 hours',
    });
    expect(created.includes).toEqual([
      { itemId: 'g', type: 'utility', label: 'Gas supply lost', when: 'Starts after 2 h, lasts 6 h' },
      { itemId: 'b', type: 'equipment', label: 'Out of service: Aria Roof Boilers B-1/2 (1 unit)', when: null, nodeId: BOILERS_ARIA },
    ]);
    expect(await service.get(demo, created.id)).toEqual(created);
    // After the starters in the list: oldest first.
    const list = await service.list(demo, BUILDING_ID);
    expect(list).toHaveLength(7);
    expect(list.find((s) => s.id === created.id)).toEqual(created);
  });

  it('checks the configuration against the building before saving anything', async () => {
    await expect(service.create(demo, { ...input(), items: [{ id: 'x', type: 'equipment', nodeId: 'no-such-node' }] })).rejects.toThrow(SimulationInputError);
    await expect(service.create(demo, { ...input(), items: [{ id: 'x', type: 'control', control: 'boilersOut', value: 12 }] })).rejects.toThrow(/from 0 to 8/);
    expect(store.simulations.size).toBe(0);
    const created = await service.create(demo, input());
    await expect(service.update(demo, created.id, { name: 'n', window: FROM_NOW_48H, items: [{ id: 'x', type: 'sensor', sensorId: 'nope', reading: { kind: 'offline' } }] })).rejects.toThrow(/no sensor/);
    expect((await service.get(demo, created.id))!.items).toEqual(created.items);
  });

  it('an edit replaces name, description, window and items, and moves updatedAt — nothing else', async () => {
    const created = await service.create(demo, input());
    clock += 2 * HOUR;
    const edited = (await service.update(demo, created.id, {
      name: 'Gas off for a week', window: { start: { kind: 'date', date: '2026-01-01' }, length: { value: 3, unit: 'months' } }, items: [{ id: 'g', type: 'utility', utility: 'gas' }],
    }))!;
    expect(edited).toMatchObject({
      id: created.id, name: 'Gas off for a week', description: '', buildingId: BUILDING_ID, createdAt: created.createdAt, createdBy: 'Dana Admin',
      updatedAt: new Date(WINTER + 2 * HOUR).toISOString(), windowLabel: '1 Jan 2026, 3 months',
    });
    expect(edited.includes.map((c) => c.label)).toEqual(['Gas supply lost']);
    expect(await service.get(demo, created.id)).toEqual(edited);
    expect(await service.update(demo, 'no-such-id', { name: 'n', window: FROM_NOW_48H, items: [] })).toBeNull();
  });

  it('a copy is a new simulation with "(copy)" after the name, within 80 characters, and no runs', async () => {
    const created = await service.create(demo, input('n'.repeat(80)));
    await service.run(demo, created.id);
    const copy = (await service.duplicate(demo, created.id))!;
    expect(copy.id).not.toBe(created.id);
    expect(copy.name).toBe(`${'n'.repeat(73)} (copy)`);
    expect(copy.name.length).toBe(80);
    expect(copy).toMatchObject({ items: created.items, window: created.window, description: created.description, lastRun: null });
    expect(await service.runs(demo, copy.id)).toEqual([]);
    expect(await service.duplicate(demo, 'no-such-id')).toBeNull();
  });

  it('deleting a simulation deletes its runs', async () => {
    const created = await service.create(demo, input());
    const run = (await service.run(demo, created.id))!;
    expect(await service.remove(demo, created.id)).toBe(true);
    expect(await service.get(demo, created.id)).toBeNull();
    expect(await service.getRun(demo, created.id, run.header.id)).toBeNull();
    expect(store.runs).toEqual([]);
    expect(await service.remove(demo, created.id)).toBe(false);
  });

  it('a building without a behaviour model has no simulations', async () => {
    await expect(service.list(demo, 'some-other-building')).rejects.toThrow(NoModelError);
    await expect(service.create(demo, { ...input(), buildingId: 'some-other-building' })).rejects.toThrow(NoModelError);
    await expect(service.restoreStarters(demo, 'some-other-building')).rejects.toThrow(NoModelError);
    expect(() => service.catalog(demo, 'some-other-building')).toThrow(NoModelError);
    expect(store.simulations.size).toBe(0);
  });
});

describe('running', () => {
  it('stores the run with a header a list can show, and the simulation carries its last run', async () => {
    const created = await service.create(demo, input());
    clock += 30 * 60_000;
    const run = (await service.run({ ...demo, name: 'Morgan Manager' }, created.id))!;
    expect(weatherAsked).toBe(1);
    expect(run.simulationId).toBe(created.id);
    expect(run.simulationName).toBe('Gas off for a morning');
    expect(run.header).toMatchObject({
      startedAt: new Date(WINTER + 30 * 60_000).toISOString(), ranBy: 'Morgan Manager',
      windowFrom: new Date(WINTER + 30 * 60_000).toISOString(), windowTo: new Date(WINTER + 30 * 60_000 + 48 * HOUR).toISOString(),
      resolution: '15min', configUpdatedAt: created.updatedAt,
    });
    expect(run.header.worst).toBe(run.result.findings[0].severity);
    expect(run.header.headline).toBe(run.result.findings[0].title);
    expect(run.header.findingCounts.problem + run.header.findingCounts.watch + run.header.findingCounts.info).toBe(run.result.findings.length);
    expect(run.result.config).toEqual({ window: created.window, items: created.items });

    expect(await service.getRun(demo, created.id, run.header.id)).toEqual(run);
    expect(await service.runs(demo, created.id)).toEqual([run.header]);
    expect((await service.get(demo, created.id))!.lastRun).toEqual(run.header);
    expect((await service.list(demo, BUILDING_ID)).find((s) => s.id === created.id)!.lastRun).toEqual(run.header);
  });

  it('can be run as often as needed; each run starts at the time it is run', async () => {
    const created = await service.create(demo, input());
    const first = (await service.run(demo, created.id))!;
    clock += 6 * HOUR;
    const second = (await service.run(demo, created.id))!;
    expect(Date.parse(second.header.windowFrom) - Date.parse(first.header.windowFrom)).toBe(6 * HOUR);
    expect((await service.runs(demo, created.id))!.map((h) => h.id)).toEqual([second.header.id, first.header.id]);
    expect((await service.get(demo, created.id))!.lastRun!.id).toBe(second.header.id);
  });

  it('a simulation on a date gives the same window whenever it is run', async () => {
    const created = await service.create(demo, { ...input(), window: { start: { kind: 'date', date: '2026-01-01' }, length: { value: 1, unit: 'months' } }, items: [] });
    const first = (await service.run(demo, created.id))!;
    clock += 40 * 24 * HOUR;
    const second = (await service.run(demo, created.id))!;
    expect([second.header.windowFrom, second.header.windowTo]).toEqual([first.header.windowFrom, first.header.windowTo]);
    expect(first.header.windowFrom).toBe('2026-01-01T08:00:00.000Z');
    expect(second.result.comparison).toEqual(first.result.comparison);
  });

  it(`keeps the newest ${MAX_RUNS_KEPT} runs of a simulation — of that simulation only`, async () => {
    const a = await service.create(demo, { ...input('a'), window: { start: { kind: 'now' }, length: { value: 2, unit: 'hours' } }, items: [] });
    const b = await service.create(demo, { ...input('b'), window: { start: { kind: 'now' }, length: { value: 2, unit: 'hours' } }, items: [] });
    const bRun = (await service.run(demo, b.id))!;
    const ids: string[] = [];
    for (let i = 0; i < MAX_RUNS_KEPT + 5; i++) {
      clock += 60_000;
      ids.push((await service.run(demo, a.id))!.header.id);
    }
    const kept = (await service.runs(demo, a.id))!;
    expect(kept).toHaveLength(MAX_RUNS_KEPT);
    expect(kept.map((h) => h.id)).toEqual(ids.slice(5).reverse());
    expect(await service.getRun(demo, a.id, ids[0])).toBeNull();
    expect(await service.getRun(demo, a.id, ids[5])).not.toBeNull();
    expect((await service.runs(demo, b.id))!.map((h) => h.id)).toEqual([bRun.header.id]);
  });

  it('a run keeps what ran: editing the simulation afterwards does not change it, and the header tells the two apart', async () => {
    const created = await service.create(demo, input());
    const run = (await service.run(demo, created.id))!;
    clock += HOUR;
    const edited = (await service.update(demo, created.id, { name: 'Renamed', window: FROM_NOW_48H, items: [] }))!;
    const stored = (await service.getRun(demo, created.id, run.header.id))!;
    expect(stored.simulationName).toBe('Gas off for a morning');
    expect(stored.result.config.items).toEqual(created.items);
    expect(stored.header.configUpdatedAt).toBe(created.updatedAt);
    expect(edited.lastRun!.configUpdatedAt).not.toBe(edited.updatedAt);
  });

  it('refuses to run what the building can no longer take, and stores nothing', async () => {
    const created = await service.create(demo, input());
    // The building changed underneath: the saved item now points at nothing.
    store.simulations.get(created.id)!.items = [{ id: 'x', type: 'equipment', nodeId: 'removed-since' }];
    await expect(service.run(demo, created.id)).rejects.toThrow(SimulationInputError);
    expect(store.runs).toEqual([]);
    expect(await service.run(demo, 'no-such-id')).toBeNull();
    expect(await service.runs(demo, 'no-such-id')).toBeNull();
  });
});

describe('one organisation never sees another’s', () => {
  it('each has its own starters, its own simulations and its own runs', async () => {
    const mine = await service.create(demo, input('Mine'));
    const myRun = (await service.run(demo, mine.id))!;
    const theirs = await service.create(other, input('Theirs'));

    const demoList = await service.list(demo, BUILDING_ID);
    const otherList = await service.list(other, BUILDING_ID);
    expect(demoList.map((s) => s.name)).toContain('Mine');
    expect(demoList.map((s) => s.name)).not.toContain('Theirs');
    expect(otherList.map((s) => s.name)).toContain('Theirs');
    expect(otherList.map((s) => s.name)).not.toContain('Mine');
    expect(otherList.filter((s) => s.starterKey).length).toBe(6);
    expect(new Set([...demoList, ...otherList].map((s) => s.id)).size).toBe(14);
    expect(otherList.every((s) => s.tenantId === 'tenant-b')).toBe(true);

    // By id: nothing to read, edit, copy, run, list or delete.
    expect(await service.get(other, mine.id)).toBeNull();
    expect(await service.update(other, mine.id, { name: 'Taken', window: FROM_NOW_48H, items: [] })).toBeNull();
    expect(await service.duplicate(other, mine.id)).toBeNull();
    expect(await service.run(other, mine.id)).toBeNull();
    expect(await service.runs(other, mine.id)).toBeNull();
    expect(await service.getRun(other, mine.id, myRun.header.id)).toBeNull();
    expect(await service.remove(other, mine.id)).toBe(false);
    expect((await service.get(demo, mine.id))!.name).toBe('Mine');
    expect((await service.runs(demo, mine.id))!).toHaveLength(1);
    expect(await service.get(demo, theirs.id)).toBeNull();
  });

  it('the store refuses a run for a simulation that is not the tenant’s', async () => {
    const mine = await service.create(demo, input());
    const run = (await service.run(demo, mine.id))!;
    const stored = (await store.getRun(DEMO_TENANT_ID, mine.id, run.header.id))!;
    await expect(store.addRun({ ...stored, tenantId: 'tenant-b', header: { ...stored.header, id: 'forged' } }, MAX_RUNS_KEPT)).rejects.toThrow();
    expect(await store.listRuns('tenant-b', mine.id)).toEqual([]);
  });
});

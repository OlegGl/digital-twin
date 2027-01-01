/**
 * The simulation API end to end on the in-memory store: bodies that do not
 * hold, another organisation's simulation, the run, its export — and that a
 * run writes nothing but the run.
 */
import { readFileSync, readdirSync, statSync } from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';
import { installTestAuth, type TestAuth } from '@/lib/auth/testing';
import { unpackSeries } from '@/lib/simulations/aggregate';
import { SIMULATION_DDL } from '@/lib/simulations/schema';
import { STARTER_SIMULATIONS } from '@/lib/simulations/starters';
import type { RunHeader, SimulationCatalog, SimulationIssue, SimulationRun, SimulationView } from '@/lib/simulations/types';
import {
  BOILERS_ARIA, BUILDING_ID, FREEZER, FROM_NOW_48H, GENERATOR, HOUR, WINTER, range,
} from './simulations-helpers';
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
  const monitoring = { calls: 0 };
  return { calls, sql, monitoring };
});

vi.mock('@/lib/db', () => ({ sql: fakes.sql, pool: { query: async () => ({ rows: [] }) } }));
vi.mock('@/lib/platform/db', async (original) => ({
  ...(await original<typeof import('@/lib/platform/db')>()),
  ensurePlatformSchema: async () => {},
  recordAudit: async () => {
    fakes.calls.push(['audit']);
    return null;
  },
}));
vi.mock('@/lib/monitoring/service', () => ({
  monitoring: new Proxy({}, { get: () => () => { fakes.monitoring.calls++; return null; } }),
}));

let t: TestAuth;
let world: RouteWorld;
beforeEach(() => {
  t = installTestAuth();
  world = installRouteWorld();
  fakes.calls.length = 0;
  fakes.monitoring.calls = 0;
});
afterEach(() => {
  t.uninstall();
  world.uninstall();
});

interface Answer<T> {
  status: number;
  body: T & { error?: string; issues?: SimulationIssue[] };
  headers: Headers;
  text: string;
}

type AnyHandler = (request: NextRequest, ctx: { params: Promise<Record<string, string>> }) => Promise<Response>;

async function send<T>(
  load: () => Promise<unknown>, method: string, url: string,
  options: { body?: unknown; params?: Record<string, string>; role?: 'admin' | 'manager'; tenantId?: string } = {},
): Promise<Answer<T>> {
  const handler = (await load()) as AnyHandler;
  const headers = await t.headersFor(options.role ?? 'admin', options.tenantId);
  const body = options.body === undefined ? undefined : typeof options.body === 'string' ? options.body : JSON.stringify(options.body);
  const res = await handler(new NextRequest(`http://localhost${url}`, { method, headers, ...(body !== undefined ? { body } : {}) }), { params: Promise.resolve(options.params ?? {}) });
  const text = await res.text();
  let parsed: unknown = null;
  try {
    parsed = JSON.parse(text);
  } catch {
    // not JSON (a CSV download)
  }
  return { status: res.status, body: parsed as Answer<T>['body'], headers: res.headers, text };
}

const api = {
  list: (buildingId = BUILDING_ID, o = {}) => send<{ simulations: SimulationView[] }>(async () => (await import('@/app/api/simulations/route')).GET, 'GET', `/api/simulations?buildingId=${buildingId}`, o),
  create: (body: unknown, o = {}) => send<{ simulation: SimulationView }>(async () => (await import('@/app/api/simulations/route')).POST, 'POST', '/api/simulations', { body, ...o }),
  catalog: (buildingId = BUILDING_ID, o = {}) => send<SimulationCatalog>(async () => (await import('@/app/api/simulations/catalog/route')).GET, 'GET', `/api/simulations/catalog?buildingId=${buildingId}`, o),
  restore: (body: unknown, o = {}) => send<{ restored: string[]; simulations: SimulationView[] }>(async () => (await import('@/app/api/simulations/restore-starters/route')).POST, 'POST', '/api/simulations/restore-starters', { body, ...o }),
  get: (id: string, o = {}) => send<{ simulation: SimulationView }>(async () => (await import('@/app/api/simulations/[id]/route')).GET, 'GET', `/api/simulations/${id}`, { params: { id }, ...o }),
  put: (id: string, body: unknown, o = {}) => send<{ simulation: SimulationView }>(async () => (await import('@/app/api/simulations/[id]/route')).PUT, 'PUT', `/api/simulations/${id}`, { params: { id }, body, ...o }),
  del: (id: string, o = {}) => send<{ deleted: boolean }>(async () => (await import('@/app/api/simulations/[id]/route')).DELETE, 'DELETE', `/api/simulations/${id}`, { params: { id }, ...o }),
  duplicate: (id: string, o = {}) => send<{ simulation: SimulationView }>(async () => (await import('@/app/api/simulations/[id]/duplicate/route')).POST, 'POST', `/api/simulations/${id}/duplicate`, { params: { id }, ...o }),
  runs: (id: string, o = {}) => send<{ runs: RunHeader[] }>(async () => (await import('@/app/api/simulations/[id]/runs/route')).GET, 'GET', `/api/simulations/${id}/runs`, { params: { id }, ...o }),
  run: (id: string, o = {}) => send<{ run: SimulationRun }>(async () => (await import('@/app/api/simulations/[id]/runs/route')).POST, 'POST', `/api/simulations/${id}/runs`, { params: { id }, ...o }),
  getRun: (id: string, runId: string, o = {}) => send<{ run: SimulationRun }>(async () => (await import('@/app/api/simulations/[id]/runs/[runId]/route')).GET, 'GET', `/api/simulations/${id}/runs/${runId}`, { params: { id, runId }, ...o }),
  export: (id: string, runId: string, query = '', o = {}) => send<SimulationRun>(async () => (await import('@/app/api/simulations/[id]/runs/[runId]/export/route')).GET, 'GET', `/api/simulations/${id}/runs/${runId}/export${query}`, { params: { id, runId }, ...o }),
};

const VALID = {
  buildingId: BUILDING_ID, name: 'Winter of 2026 with a gas cut', description: 'Two boiler pairs out in turn, then the gas',
  window: { start: { kind: 'date', date: '2026-01-01' }, length: { value: 3, unit: 'months' } },
  items: [
    { id: 'aria', type: 'equipment', nodeId: BOILERS_ARIA, when: range(240, 120) },
    { id: 'gen', type: 'equipment', nodeId: GENERATOR },
    { id: 'gas', type: 'utility', utility: 'gas', when: range(720, 12) },
    { id: 'freezer', type: 'sensor', sensorId: FREEZER, reading: { kind: 'value', value: 15 }, when: range(720, 12) },
  ],
};

describe('listing and the catalog', () => {
  it('the first list carries the starter simulations; every answer is no-store', async () => {
    const res = await api.list();
    expect(res.status).toBe(200);
    expect(res.headers.get('Cache-Control')).toBe('no-store');
    expect(res.body.simulations.map((s) => s.starterKey)).toEqual(STARTER_SIMULATIONS.map((s) => s.starterKey));
    expect(res.body.simulations[0]).toMatchObject({ name: 'Cold snap, 2 boilers out', windowLabel: 'From now, 48 hours', lastRun: null, createdBy: 'Starter simulation' });
    expect((await api.list()).body.simulations.map((s) => s.id)).toEqual(res.body.simulations.map((s) => s.id));
  });

  it('a manager may do what an admin may', async () => {
    expect((await api.list(BUILDING_ID, { role: 'manager' })).status).toBe(200);
    const created = await api.create(VALID, { role: 'manager' });
    expect(created.status).toBe(201);
    expect(created.body.simulation.createdBy).toBe('Demo property manager');
  });

  it('needs a building, and one with a behaviour model', async () => {
    const missing = await send(async () => (await import('@/app/api/simulations/route')).GET, 'GET', '/api/simulations');
    expect(missing.status).toBe(400);
    expect((await api.list('some-other-building')).status).toBe(404);
    expect((await api.catalog('some-other-building')).status).toBe(404);
    expect((await api.restore({ buildingId: 'some-other-building' })).status).toBe(404);
    expect((await api.create({ ...VALID, buildingId: 'some-other-building' })).status).toBe(404);
    expect((await api.list('some-other-building')).body.error).toBe('No behaviour model is configured for this building');
  });

  it('the catalog lists what a simulation can include, with where it is', async () => {
    const res = await api.catalog();
    expect(res.status).toBe(200);
    const c = res.body;
    expect(c.buildingId).toBe(BUILDING_ID);
    expect(c.equipment.map((g) => g.systemType)).toEqual(expect.arrayContaining(['ELECTRICAL', 'HVAC', 'WATER', 'GAS']));
    const boilers = c.equipment.flatMap((g) => g.nodes).find((n) => n.id === BOILERS_ARIA)!;
    expect(boilers).toMatchObject({
      name: 'Aria Roof Boilers B-1/2', kind: 'equipment', modelKind: 'boilers', structureId: 'aria',
      units: { count: 2, unitName: 'boiler', tags: ['B-1', 'B-2'] },
    });
    expect(boilers.position).toEqual({ x: expect.any(Number), y: expect.any(Number), z: expect.any(Number) });
    expect(c.equipment.flatMap((g) => g.nodes).find((n) => n.id === GENERATOR)).toMatchObject({ modelKind: null, units: null });
    expect(c.equipment.flatMap((g) => g.nodes)).toHaveLength(78);

    expect(c.sensors).toHaveLength(510);
    const freezer = c.sensors.find((s) => s.id === FREEZER)!;
    expect(freezer).toMatchObject({ name: 'Walk-In Freezer', type: 'HVAC', role: 'cold-storage', unit: '°F', min: -12, max: 2, structureId: 'wfm' });
    expect(freezer.alarmLimits).toEqual([{ severity: 'critical', direction: 'above', value: 5, label: 'Critical above 5 °F' }]);
    expect(freezer.position).toEqual({ x: -170, y: 10, z: -178 });
    const produce = c.sensors.find((s) => s.name === 'Produce')!;
    expect(produce.alarmLimits.map((l) => [l.severity, l.direction, l.value])).toEqual([['warning', 'above', 80], ['critical', 'above', 85], ['warning', 'below', 62], ['critical', 'below', 57]]);

    expect(c.utilities.map((u) => [u.utility, u.systemType, u.sources.map((s) => s.id)])).toEqual([
      ['electricity', 'ELECTRICAL', ['w22-elec-src']], ['gas', 'GAS', ['w22-gas-src']], ['water', 'WATER', ['w22-water-src']],
    ]);
    expect(c.controls.find((x) => x.key === 'boilersOut')).toMatchObject({ min: 0, max: 8, step: 1, default: 0, unit: 'boilers', combine: 'add' });
    expect(c.controls.find((x) => x.key === 'setpoint.loopLowF')).toMatchObject({ min: 50, max: 75, default: 65, unit: '°F', combine: 'last' });
    expect(c.designWeather.map((d) => d.id)).toEqual(['cold-snap', 'heat-wave']);
    expect(c.limits).toMatchObject({ maxItems: 60, maxWindowDays: 366, maxRunsKept: 20, nameLength: 80, descriptionLength: 400 });
  });
});

describe('bodies that do not hold', () => {
  it.each([
    ['not JSON', '{nope'],
    ['no building', { ...VALID, buildingId: undefined }],
    ['no name', { ...VALID, name: '' }],
    ['a name of 81 characters', { ...VALID, name: 'x'.repeat(81) }],
    ['an unknown key', { ...VALID, surprise: 1 }],
    ['no window', { ...VALID, window: undefined }],
    ['367 days', { ...VALID, window: { start: { kind: 'now' }, length: { value: 367, unit: 'days' } } }],
    ['a date that is not one', { ...VALID, window: { start: { kind: 'date', date: '1-1-26' }, length: { value: 3, unit: 'months' } } }],
    ['61 items', { ...VALID, items: Array.from({ length: 61 }, (_, i) => ({ id: `i${i}`, type: 'utility', utility: 'water' })) }],
    ['an unknown kind of item', { ...VALID, items: [{ id: 'a', type: 'earthquake' }] }],
    ['equipment the building does not have', { ...VALID, items: [{ id: 'a', type: 'equipment', nodeId: 'no-such-node' }] }],
    ['a sensor the building does not have', { ...VALID, items: [{ id: 'a', type: 'sensor', sensorId: 'no-such-sensor', reading: { kind: 'offline' } }] }],
    ['more units than the equipment has', { ...VALID, items: [{ id: 'a', type: 'equipment', nodeId: BOILERS_ARIA, units: 3 }] }],
    ['a control outside its range', { ...VALID, items: [{ id: 'a', type: 'control', control: 'boilersOut', value: 9 }] }],
    ['an unknown control', { ...VALID, items: [{ id: 'a', type: 'control', control: 'gravity', value: 1 }] }],
    ['an item that starts after the end', { ...VALID, window: FROM_NOW_48H, items: [{ id: 'a', type: 'utility', utility: 'gas', when: range(60, 2) }] }],
  ])('POST answers 400 for %s, with a sentence, and saves nothing', async (_name, body) => {
    const res = await api.create(body);
    expect(res.status).toBe(400);
    expect(res.body.error).toBeTruthy();
    expect(res.body.issues!.length).toBeGreaterThan(0);
    expect(res.body.issues!.every((i) => typeof i.message === 'string' && i.message.length > 0)).toBe(true);
    expect(res.headers.get('Cache-Control')).toBe('no-store');
    expect(world.store.simulations.size).toBe(0);
  });

  it('says how long a simulation may be, in the unit that was asked for', async () => {
    const tooLong = (value: number, unit: string) => api.create({ ...VALID, items: [], window: { start: { kind: 'now' }, length: { value, unit } } });
    expect((await tooLong(367, 'days')).body.issues).toEqual([{ itemId: null, field: 'window.length.value', message: 'A simulation covers at most 366 days' }]);
    expect((await tooLong(13, 'months')).body.issues![0].message).toBe('A simulation covers at most 366 days (12 months)');
    expect((await tooLong(9000, 'hours')).body.issues![0].message).toBe('A simulation covers at most 366 days (8784 hours)');
    expect((await tooLong(366, 'days')).status).toBe(201);
  });

  it('says which item a problem belongs to — from the building check and from the schema alike', async () => {
    const building = await api.create({ ...VALID, items: [VALID.items[0], { id: 'too-many', type: 'equipment', nodeId: BOILERS_ARIA, units: 3 }] });
    expect(building.body.issues).toEqual([{ itemId: 'too-many', field: 'units', message: 'Aria Roof Boilers B-1/2 has 2 boilers, not 3.' }]);
    expect(building.body.error).toBe('Aria Roof Boilers B-1/2 has 2 boilers, not 3.');
    const schema = await api.create({ ...VALID, items: [VALID.items[0], { id: 'bad-reading', type: 'sensor', sensorId: FREEZER, reading: { kind: 'value', value: 'hot' } }] });
    expect(schema.body.issues![0]).toMatchObject({ itemId: 'bad-reading', field: 'reading.value' });
    const whole = await api.create({ ...VALID, name: '' });
    expect(whole.body.issues).toEqual([{ itemId: null, field: 'name', message: 'Give the simulation a name' }]);
  });

  it('PUT checks the same way and leaves the saved simulation as it was', async () => {
    const { simulation } = (await api.create(VALID)).body;
    for (const body of ['{nope', { name: 'x' }, { ...VALID, buildingId: undefined, items: [{ id: 'a', type: 'equipment', nodeId: 'nope' }] }, { name: 'x', window: FROM_NOW_48H, items: [], buildingId: BUILDING_ID }]) {
      const res = await api.put(simulation.id, body);
      expect(res.status).toBe(400);
      expect(res.body.issues!.length).toBeGreaterThan(0);
    }
    expect((await api.get(simulation.id)).body.simulation).toEqual(simulation);
    expect((await api.restore({})).status).toBe(400);
    expect((await api.restore('{nope')).status).toBe(400);
  });

  it('an export in a format that does not exist is a 400', async () => {
    const { simulation } = (await api.create({ ...VALID, window: FROM_NOW_48H, items: [] })).body;
    const { run } = (await api.run(simulation.id)).body;
    const res = await api.export(simulation.id, run.header.id, '?format=xlsx');
    expect(res.status).toBe(400);
    expect(res.body.error).toBe('format must be csv or json');
  });
});

describe('a simulation from start to finish', () => {
  it('create, read, edit, copy, run, read the run, delete', async () => {
    const created = await api.create(VALID);
    expect(created.status).toBe(201);
    const sim = created.body.simulation;
    expect(sim).toMatchObject({ name: VALID.name, description: VALID.description, windowLabel: '1 Jan 2026, 3 months', starterKey: null, createdBy: 'Demo admin', lastRun: null });
    expect(sim.includes.map((c) => c.label)).toEqual([
      'Out of service: Aria Roof Boilers B-1/2', 'Out of service: Emergency Generator', 'Gas supply lost', 'Walk-In Freezer reads 15 °F',
    ]);
    expect((await api.get(sim.id)).body.simulation).toEqual(sim);

    world.advance(HOUR);
    const edited = await api.put(sim.id, { name: 'Renamed', window: VALID.window, items: VALID.items.slice(0, 3) });
    expect(edited.status).toBe(200);
    expect(edited.body.simulation).toMatchObject({ id: sim.id, name: 'Renamed', description: '', createdAt: sim.createdAt });
    expect(edited.body.simulation.updatedAt).not.toBe(sim.updatedAt);
    expect(edited.body.simulation.items).toHaveLength(3);

    const copy = await api.duplicate(sim.id);
    expect(copy.status).toBe(201);
    expect(copy.body.simulation).toMatchObject({ name: 'Renamed (copy)', starterKey: null, lastRun: null });
    expect(copy.body.simulation.id).not.toBe(sim.id);

    const ran = await api.run(sim.id);
    expect(ran.status).toBe(201);
    const { run } = ran.body;
    expect(run.simulationId).toBe(sim.id);
    expect(run.simulationName).toBe('Renamed');
    expect(run.header).toMatchObject({ ranBy: 'Demo admin', windowFrom: '2026-01-01T08:00:00.000Z', windowTo: '2026-04-01T07:00:00.000Z', resolution: 'hour', worst: 'problem' });
    expect(run.result.findings[0].severity).toBe('problem');
    expect(run.result.equipment).toHaveLength(2);
    expect(run.result.utilities).toHaveLength(1);
    expect(unpackSeries(run.result.series)).toHaveLength(2160);

    expect((await api.getRun(sim.id, run.header.id)).body.run).toEqual(run);
    expect((await api.runs(sim.id)).body.runs).toEqual([run.header]);
    expect((await api.get(sim.id)).body.simulation.lastRun).toEqual(run.header);
    expect((await api.list()).body.simulations.find((s) => s.id === sim.id)!.lastRun).toEqual(run.header);

    expect((await api.del(sim.id)).body).toEqual({ deleted: true });
    expect((await api.get(sim.id)).status).toBe(404);
    expect((await api.getRun(sim.id, run.header.id)).status).toBe(404);
    expect((await api.del(sim.id)).status).toBe(404);
    // The copy is its own simulation.
    expect((await api.get(copy.body.simulation.id)).status).toBe(200);
  });

  it('a starter runs from the list, and restore brings back a deleted one', async () => {
    const list = (await api.list()).body.simulations;
    const ran = await api.run(list[0].id);
    expect(ran.status).toBe(201);
    expect(ran.body.run.header).toMatchObject({ resolution: '15min', windowFrom: new Date(WINTER).toISOString() });
    expect(ran.body.run.result.window.label).toBe('From now, 48 hours');
    expect((await api.del(list[1].id)).status).toBe(200);
    expect((await api.list()).body.simulations).toHaveLength(5);
    const restored = await api.restore({ buildingId: BUILDING_ID });
    expect(restored.status).toBe(200);
    expect(restored.body.restored).toEqual([list[1].starterKey]);
    expect(restored.body.simulations).toHaveLength(6);
  });

  it('answers 404 for a simulation or a run that does not exist', async () => {
    const { simulation } = (await api.create({ ...VALID, window: FROM_NOW_48H, items: [] })).body;
    for (const res of [
      await api.get('no-such-id'), await api.put('no-such-id', { name: 'x', window: FROM_NOW_48H, items: [] }), await api.del('no-such-id'),
      await api.duplicate('no-such-id'), await api.runs('no-such-id'), await api.run('no-such-id'),
      await api.getRun(simulation.id, 'no-such-run'), await api.export(simulation.id, 'no-such-run'),
    ]) {
      expect(res.status).toBe(404);
      expect(res.body.error).toBeTruthy();
      expect(res.headers.get('Cache-Control')).toBe('no-store');
    }
  });
});

describe('when the store fails', () => {
  it('answers 500 as JSON with a plain sentence, not a stack', async () => {
    const { simulation } = (await api.create({ ...VALID, window: FROM_NOW_48H, items: [] })).body;
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    world.store.get = async () => {
      throw new Error('connection refused at 10.0.0.1');
    };
    for (const res of [await api.get(simulation.id), await api.run(simulation.id), await api.runs(simulation.id), await api.duplicate(simulation.id)]) {
      expect(res.status).toBe(500);
      expect(res.body).toEqual({ error: 'Something went wrong — nothing was changed' });
      expect(res.headers.get('Cache-Control')).toBe('no-store');
    }
    expect(log).toHaveBeenCalled();
    log.mockRestore();
  });
});

describe('another organisation', () => {
  it('gets 404 for every simulation and run of this one, and changes nothing', async () => {
    const { simulation } = (await api.create(VALID)).body;
    const { run } = (await api.run(simulation.id)).body;
    const them = { role: 'admin' as const, tenantId: 'tenant-b' };
    const writes = world.store.writes;

    for (const res of [
      await api.get(simulation.id, them),
      await api.put(simulation.id, { name: 'Taken', window: FROM_NOW_48H, items: [] }, them),
      await api.del(simulation.id, them),
      await api.duplicate(simulation.id, them),
      await api.runs(simulation.id, them),
      await api.run(simulation.id, them),
      await api.getRun(simulation.id, run.header.id, them),
      await api.export(simulation.id, run.header.id, '?format=json', them),
      await api.export(simulation.id, run.header.id, '?format=csv', them),
      // The bundled buildings are the demo organisation's: another one has no model to simulate.
      await api.list(BUILDING_ID, them),
      await api.catalog(BUILDING_ID, them),
      await api.create(VALID, them),
      await api.restore({ buildingId: BUILDING_ID }, them),
    ]) {
      expect(res.status).toBe(404);
      expect(res.text).not.toContain(VALID.name);
    }
    expect(world.store.writes).toBe(writes);
    expect((await api.get(simulation.id)).body.simulation.name).toBe(VALID.name);
    expect((await api.runs(simulation.id)).body.runs).toHaveLength(1);
  });
});

describe('export', () => {
  async function aRun(body: unknown = VALID) {
    const { simulation } = (await api.create(body)).body;
    const { run } = (await api.run(simulation.id)).body;
    return { simulation, run };
  }

  it('CSV: a comment block that says what it is, then one line per stored row with baseline and scenario side by side', async () => {
    const { simulation, run } = await aRun();
    const res = await api.export(simulation.id, run.header.id, '?format=csv');
    expect(res.status).toBe(200);
    expect(res.headers.get('Content-Type')).toBe('text/csv; charset=utf-8');
    expect(res.headers.get('Content-Disposition')).toBe('attachment; filename="simulation-winter-of-2026-with-a-gas-cut-2026-12-30T1200.csv"');
    expect(res.headers.get('Cache-Control')).toBe('no-store');

    const lines = res.text.trimEnd().split('\n');
    const comments = lines.filter((l) => l.startsWith('#'));
    expect(comments[0]).toBe('# Simulation: Winter of 2026 with a gas cut');
    expect(comments[1]).toBe('# Window: 1 Jan 2026, 3 months — 2026-01-01T08:00:00.000Z to 2026-04-01T07:00:00.000Z (2159 hours)');
    expect(comments[2]).toMatch(/^# Includes: Out of service: Aria Roof Boilers B-1\/2 \[Starts after 10 days, lasts 5 days\]; .*Gas supply lost \[Starts after 30 days, lasts 12 h\]/);
    expect(comments[3]).toMatch(/^# Resolution: one row per 1 hour\./);
    expect(comments[4]).toBe('# Run: 2026-12-30T12:00:00.000Z by Demo admin');
    expect(comments.join('\n')).toMatch(/Every figure is modelled — not a measurement/);
    // The comment block comes first and nothing else is a comment.
    expect(lines.slice(0, comments.length)).toEqual(comments);

    const [header, ...rows] = lines.slice(comments.length);
    const columns = header.split(',');
    expect(columns.slice(0, 3)).toEqual(['time', 'steps', 'weather_origin']);
    const baseline = columns.filter((c) => c.startsWith('baseline_'));
    const scenario = columns.filter((c) => c.startsWith('scenario_'));
    expect(baseline.length).toBeGreaterThan(30);
    expect(scenario.map((c) => c.replace('scenario_', ''))).toEqual(baseline.map((c) => c.replace('baseline_', '')));
    expect(columns).toEqual(expect.arrayContaining(['baseline_electric_kw_mean', 'scenario_electric_kw_peak', 'scenario_electricity_kwh_total', 'scenario_boilers_available_min', 'baseline_kw_aria_mean']));
    expect(new Set(columns).size).toBe(columns.length);

    const stored = unpackSeries(run.result.series);
    expect(rows).toHaveLength(stored.length);
    expect(rows.every((r) => r.split(',').length === columns.length)).toBe(true);
    const cell = (row: string, name: string) => row.split(',')[columns.indexOf(name)];
    expect(cell(rows[0], 'time')).toBe('2026-01-01T08:00:00.000Z');
    expect(cell(rows[0], 'steps')).toBe('4');
    expect(cell(rows[0], 'weather_origin')).toBe('generated');
    expect(Number(cell(rows[725], 'scenario_boilers_available_min'))).toBe(0); // the gas is off
    expect(Number(cell(rows[725], 'baseline_boilers_available_min'))).toBe(8);
    expect(Number(cell(rows[100], 'baseline_electric_kw_mean'))).toBe(stored[100].baseline.electricKw.mean);
    expect(Number(cell(rows[100], 'scenario_gas_therms_total'))).toBe(stored[100].scenario.gasTherms);
    // The totals in the file add up to the run's.
    const total = rows.reduce((s, r) => s + Number(cell(r, 'scenario_electricity_kwh_total')), 0);
    expect(Math.abs(total - run.result.comparison.scenario.electricityKwh)).toBeLessThan(rows.length * 0.005);
  });

  it('CSV is the default, and a name or description with line breaks cannot break the comment block', async () => {
    const { simulation, run } = await aRun({ ...VALID, name: 'Two\nlines, "quoted"', window: FROM_NOW_48H, items: [] });
    const res = await api.export(simulation.id, run.header.id);
    expect(res.headers.get('Content-Type')).toBe('text/csv; charset=utf-8');
    expect(res.headers.get('Content-Disposition')).toBe('attachment; filename="simulation-two-lines-quoted-2026-12-30T1200.csv"');
    const lines = res.text.trimEnd().split('\n');
    expect(lines[0]).toBe('# Simulation: Two lines, "quoted"');
    expect(lines.filter((l) => !l.startsWith('#'))).toHaveLength(1 + 193);
    expect(lines[2]).toBe('# Includes: nothing');
  });

  it('JSON: the whole stored run', async () => {
    const { simulation, run } = await aRun();
    const res = await api.export(simulation.id, run.header.id, '?format=json');
    expect(res.status).toBe(200);
    expect(res.headers.get('Content-Type')).toBe('application/json; charset=utf-8');
    expect(res.headers.get('Content-Disposition')).toMatch(/^attachment; filename="simulation-winter-of-2026-with-a-gas-cut-2026-12-30T1200\.json"$/);
    expect(res.body).toEqual(run);
    expect(res.body.result.outputDetail).toMatch(/modelled/);
    // Not indented: a pretty-printed run is three times the size.
    expect(res.text).toBe(JSON.stringify(run));
  });
});

describe('a run is a calculation stored with the simulation, and nothing else', () => {
  it('writes one run to the simulation store and touches nothing beside it: no database, no alert, no audit entry, no cookie', async () => {
    const { simulation } = (await api.create(VALID)).body;
    fakes.calls.length = 0;
    const before = { writes: world.store.writes, simulations: structuredClone([...world.store.simulations.values()]) };

    const res = await api.run(simulation.id);
    expect(res.status).toBe(201);
    expect(res.body.run.result.sensors[0].alarms.length).toBeGreaterThan(0); // an alarm WOULD be raised…
    expect(world.store.writes).toBe(before.writes + 1);
    expect(world.store.runs).toHaveLength(1);
    expect([...world.store.simulations.values()]).toEqual(before.simulations);
    expect(fakes.calls).toEqual([]); // …and nothing reached the database client or the audit log
    expect(fakes.monitoring.calls).toBe(0);
    expect(res.headers.get('Set-Cookie')).toBeNull();
    expect(world.weatherAsked()).toBe(1);
    // Reading a run and exporting it write nothing at all.
    await api.getRun(simulation.id, res.body.run.header.id);
    await api.export(simulation.id, res.body.run.header.id, '?format=csv');
    await api.runs(simulation.id);
    expect(world.store.writes).toBe(before.writes + 1);
  });

  it('no simulation code reaches the alert registry, incidents, work orders, the simulator, the predictor or a cookie', () => {
    const root = path.resolve(__dirname, '..', 'src');
    const files: string[] = [];
    const walk = (dir: string) => {
      for (const entry of readdirSync(dir)) {
        const full = path.join(dir, entry);
        if (statSync(full).isDirectory()) walk(full);
        else if (/\.tsx?$/.test(entry)) files.push(full);
      }
    };
    walk(path.join(root, 'lib', 'simulations'));
    walk(path.join(root, 'app', 'api', 'simulations'));
    expect(files.length).toBeGreaterThan(20);
    // The pure parts of monitoring the alarm check runs on — and nothing else of it.
    const pureMonitoring = new Set(['@/lib/monitoring/engine', '@/lib/monitoring/rules', '@/lib/monitoring/series', '@/lib/monitoring/types']);
    for (const file of files) {
      const source = readFileSync(file, 'utf8');
      const imports = [...source.matchAll(/from '([^']+)'/g), ...source.matchAll(/import\('([^']+)'\)/g)].map((m) => m[1]);
      for (const target of imports) {
        const where = `${path.relative(root, file)} imports ${target}`;
        if (target.startsWith('@/lib/monitoring')) expect(pureMonitoring.has(target), where).toBe(true);
        expect(target, where).not.toMatch(/\/(dbQueries|incidents|maintenance|predict|costing|integrations)(\/|$)|next\/headers|\/simulator/);
        // Only the store talks to the database.
        if (!file.endsWith(path.join('simulations', 'pgStore.ts'))) expect(target, where).not.toMatch(/^@\/lib\/db$/);
      }
      expect(source, path.relative(root, file)).not.toMatch(/cookies\(|Set-Cookie|localStorage|sessionStorage|recordAudit/);
    }
  });

  it('the Postgres store names no table but the simulation ones', () => {
    const source = readFileSync(path.resolve(__dirname, '..', 'src', 'lib', 'simulations', 'pgStore.ts'), 'utf8');
    const tables = new Set<string>();
    for (const m of source.matchAll(/\b(?:FROM|INTO|UPDATE|JOIN)\s+([a-z_]+)/g)) tables.add(m[1]);
    // `claim` and `added` are the statement's own CTEs; jsonb_to_recordset reads its argument.
    expect([...tables].sort()).toEqual(['added', 'claim', 'jsonb_to_recordset', 'saved_simulation_runs', 'saved_simulation_starters', 'saved_simulations']);
    // `simulation_runs` is the fault simulator's registry (src/lib/auth/schema.ts): these tables must not share its name.
    expect(source).not.toMatch(/(?<!saved_)simulation_runs/);
    // And the schema creates only those, additively.
    for (const statement of SIMULATION_DDL) {
      expect(statement).toMatch(/^CREATE (TABLE|INDEX|UNIQUE INDEX) IF NOT EXISTS (idx_)?saved_simulation/);
      expect(statement.replace('ON DELETE CASCADE', '')).not.toMatch(/\b(DROP|ALTER|DELETE|UPDATE|TRUNCATE)\b/);
    }
  });
});

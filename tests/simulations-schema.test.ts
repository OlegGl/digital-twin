/** What a saved simulation may hold: the schema, and the check against the building. */
import { describe, expect, it } from 'vitest';
import { controlDefs } from '@/lib/simulations/controls';
import {
  MAX_SIMULATION_ITEMS, SimulationConfigSchema, SimulationCreateSchema, SimulationInputError, SimulationUpdateSchema,
  type SimulationItem,
} from '@/lib/simulations/types';
import { assertValidSimulation, simulationIssues } from '@/lib/simulations/validate';
import {
  BOILERS_ARIA, BUILDING_ID, COOLING_TOWERS, FREEZER, FROM_NOW_48H, GENERATOR, WINTER, building, config, range,
} from './simulations-helpers';

const parse = (value: unknown) => SimulationConfigSchema.safeParse(value);
const issues = (items: SimulationItem[], window = FROM_NOW_48H) => simulationIssues(building, config(items, window), WINTER);

describe('the schema', () => {
  it('takes every kind of item, each with or without its own time', () => {
    const ok = parse({
      window: { start: { kind: 'date', date: '2026-01-01' }, length: { value: 3, unit: 'months' } },
      items: [
        { id: 'a', type: 'weather', design: 'cold-snap' },
        { id: 'b', type: 'weather', offsetF: -10, when: { kind: 'range', startHours: 24, durationHours: 48 } },
        { id: 'c', type: 'equipment', nodeId: BOILERS_ARIA, units: 1, when: { kind: 'tonight' } },
        { id: 'd', type: 'equipment', nodeId: GENERATOR },
        { id: 'e', type: 'utility', utility: 'gas' },
        { id: 'f', type: 'sensor', sensorId: FREEZER, reading: { kind: 'value', value: 12 } },
        { id: 'g', type: 'sensor', sensorId: FREEZER, reading: { kind: 'offline' } },
        { id: 'h', type: 'control', control: 'setpoint.loopLowF', value: 60 },
      ],
    });
    expect(ok.success).toBe(true);
  });

  it('takes an empty simulation: a window and nothing in it', () => {
    expect(parse({ window: FROM_NOW_48H, items: [] }).success).toBe(true);
  });

  it.each([
    ['no window', { items: [] }],
    ['an unknown key', { window: FROM_NOW_48H, items: [], surprise: 1 }],
    ['an unknown start', { window: { start: { kind: 'yesterday' }, length: { value: 1, unit: 'days' } }, items: [] }],
    ['a date that is not a date', { window: { start: { kind: 'date', date: '1-1-26' }, length: { value: 3, unit: 'months' } }, items: [] }],
    ['a day the calendar does not have', { window: { start: { kind: 'date', date: '2026-02-30' }, length: { value: 1, unit: 'days' } }, items: [] }],
    ['a year out of range', { window: { start: { kind: 'date', date: '1999-12-31' }, length: { value: 1, unit: 'days' } }, items: [] }],
    ['a length of nothing', { window: { start: { kind: 'now' }, length: { value: 0, unit: 'hours' } }, items: [] }],
    ['half an hour', { window: { start: { kind: 'now' }, length: { value: 0.5, unit: 'hours' } }, items: [] }],
    ['an unknown unit', { window: { start: { kind: 'now' }, length: { value: 2, unit: 'weeks' } }, items: [] }],
    ['367 days', { window: { start: { kind: 'now' }, length: { value: 367, unit: 'days' } }, items: [] }],
    ['13 months', { window: { start: { kind: 'now' }, length: { value: 13, unit: 'months' } }, items: [] }],
    ['8,785 hours', { window: { start: { kind: 'now' }, length: { value: 8785, unit: 'hours' } }, items: [] }],
    ['an unknown kind of item', { window: FROM_NOW_48H, items: [{ id: 'a', type: 'earthquake' }] }],
    ['an item without an id', { window: FROM_NOW_48H, items: [{ type: 'utility', utility: 'gas' }] }],
    ['an id with a space', { window: FROM_NOW_48H, items: [{ id: 'a b', type: 'utility', utility: 'gas' }] }],
    ['an unknown design condition', { window: FROM_NOW_48H, items: [{ id: 'a', type: 'weather', design: 'blizzard' }] }],
    ['a shift of 60 °F', { window: FROM_NOW_48H, items: [{ id: 'a', type: 'weather', offsetF: 60 }] }],
    ['an unknown utility', { window: FROM_NOW_48H, items: [{ id: 'a', type: 'utility', utility: 'steam' }] }],
    ['an unknown control', { window: FROM_NOW_48H, items: [{ id: 'a', type: 'control', control: 'gravity', value: 1 }] }],
    ['a control without a value', { window: FROM_NOW_48H, items: [{ id: 'a', type: 'control', control: 'boilersOut' }] }],
    ['a reading that is not a number', { window: FROM_NOW_48H, items: [{ id: 'a', type: 'sensor', sensorId: FREEZER, reading: { kind: 'value', value: 'hot' } }] }],
    ['a sensor without a reading', { window: FROM_NOW_48H, items: [{ id: 'a', type: 'sensor', sensorId: FREEZER }] }],
    ['half a unit', { window: FROM_NOW_48H, items: [{ id: 'a', type: 'equipment', nodeId: BOILERS_ARIA, units: 0.5 }] }],
    ['a time that lasts nothing', { window: FROM_NOW_48H, items: [{ id: 'a', type: 'utility', utility: 'gas', when: { kind: 'range', startHours: 0, durationHours: 0 } }] }],
    ['a time that starts before the window', { window: FROM_NOW_48H, items: [{ id: 'a', type: 'utility', utility: 'gas', when: { kind: 'range', startHours: -1, durationHours: 2 } }] }],
    ['a key the item does not have', { window: FROM_NOW_48H, items: [{ id: 'a', type: 'utility', utility: 'gas', units: 2 }] }],
  ])('refuses %s', (_name, value) => {
    expect(parse(value).success).toBe(false);
  });

  it(`holds at most ${MAX_SIMULATION_ITEMS} items`, () => {
    const many = (n: number) => Array.from({ length: n }, (_, i) => ({ id: `i${i}`, type: 'control', control: 'extraEvChargers', value: 1 }));
    expect(parse({ window: FROM_NOW_48H, items: many(MAX_SIMULATION_ITEMS) }).success).toBe(true);
    const over = parse({ window: FROM_NOW_48H, items: many(MAX_SIMULATION_ITEMS + 1) });
    expect(over.success).toBe(false);
    expect(over.error!.issues[0].message).toContain(`at most ${MAX_SIMULATION_ITEMS} items`);
  });

  it('a new simulation needs a building and a name of 1 to 80 characters; the description is at most 400', () => {
    const body = { buildingId: BUILDING_ID, name: '  Gas off for a day  ', window: FROM_NOW_48H, items: [] };
    const parsed = SimulationCreateSchema.parse(body);
    expect(parsed.name).toBe('Gas off for a day');
    expect(parsed.description).toBeUndefined();
    expect(SimulationCreateSchema.safeParse({ ...body, name: '   ' }).success).toBe(false);
    expect(SimulationCreateSchema.safeParse({ ...body, name: 'x'.repeat(81) }).success).toBe(false);
    expect(SimulationCreateSchema.safeParse({ ...body, name: 'x'.repeat(80) }).success).toBe(true);
    expect(SimulationCreateSchema.safeParse({ ...body, description: 'x'.repeat(401) }).success).toBe(false);
    expect(SimulationCreateSchema.safeParse({ ...body, description: 'x'.repeat(400) }).success).toBe(true);
    expect(SimulationCreateSchema.safeParse({ ...body, buildingId: undefined }).success).toBe(false);
    // An edit replaces everything but the building.
    expect(SimulationUpdateSchema.safeParse({ name: 'n', window: FROM_NOW_48H, items: [] }).success).toBe(true);
    expect(SimulationUpdateSchema.safeParse({ buildingId: BUILDING_ID, name: 'n', window: FROM_NOW_48H, items: [] }).success).toBe(false);
  });
});

describe('the check against the building', () => {
  it('finds nothing wrong with things the building has', () => {
    expect(issues([
      { id: 'a', type: 'equipment', nodeId: BOILERS_ARIA, units: 2 },
      { id: 'b', type: 'equipment', nodeId: GENERATOR },
      { id: 'c', type: 'sensor', sensorId: FREEZER, reading: { kind: 'value', value: 40 } },
      { id: 'd', type: 'control', control: 'boilersOut', value: 8 },
      { id: 'e', type: 'utility', utility: 'water', when: range(47, 100) },
    ])).toEqual([]);
  });

  it.each([
    ['equipment the building does not have', { id: 'x', type: 'equipment', nodeId: 'no-such-node' }, 'nodeId', /no equipment with the id "no-such-node"/],
    ['a sensor the building does not have', { id: 'x', type: 'sensor', sensorId: 'no-such-sensor', reading: { kind: 'offline' } }, 'sensorId', /no sensor with the id "no-such-sensor"/],
    ['more units than the equipment has', { id: 'x', type: 'equipment', nodeId: BOILERS_ARIA, units: 3 }, 'units', /has 2 boilers, not 3/],
    ['more cells than the towers have', { id: 'x', type: 'equipment', nodeId: COOLING_TOWERS, units: 3 }, 'units', /has 2 cells, not 3/],
    ['units of something that is one item', { id: 'x', type: 'equipment', nodeId: GENERATOR, units: 1 }, 'units', /single item/],
    ['more boilers out than the block has', { id: 'x', type: 'control', control: 'boilersOut', value: 9 }, 'value', /from 0 to 8 boilers/],
    ['heat rejection over 100 %', { id: 'x', type: 'control', control: 'heatRejectionPct', value: 140 }, 'value', /from 0 to 100 %/],
    ['half a charger', { id: 'x', type: 'control', control: 'extraEvChargers', value: 2.5 }, 'value', /whole number/],
    ['a loop setpoint the heat pumps cannot take', { id: 'x', type: 'control', control: 'setpoint.loopLowF', value: 40 }, 'value', /from 50 to 75 °F/],
    ['a negative use of the space', { id: 'x', type: 'control', control: 'occupancy.hotel', value: -5 }, 'value', /from 0 to 150 %/],
    ['weather that changes nothing', { id: 'x', type: 'weather' }, 'design', /changes nothing/],
    ['an item that starts after the end', { id: 'x', type: 'utility', utility: 'gas', when: range(48, 2) }, 'when', /only 48 hours long/],
  ] as Array<[string, SimulationItem, string, RegExp]>)('names %s, next to the item', (_name, item, field, message) => {
    const found = issues([{ id: 'fine', type: 'utility', utility: 'water' }, item]);
    expect(found).toHaveLength(1);
    expect(found[0]).toMatchObject({ itemId: 'x', field });
    expect(found[0].message).toMatch(message);
  });

  it('names every problem at once, and two items that share an id', () => {
    const found = issues([
      { id: 'same', type: 'equipment', nodeId: 'nope' },
      { id: 'same', type: 'control', control: 'boilersOut', value: 20 },
    ]);
    expect(found.map((i) => i.field)).toEqual(['nodeId', 'id', 'value']);
  });

  it('the longest windows the schema allows fit: twelve calendar months over a leap year, and 366 days', () => {
    expect(issues([], { start: { kind: 'date', date: '2024-01-01' }, length: { value: 12, unit: 'months' } })).toEqual([]);
    expect(issues([], { start: { kind: 'now' }, length: { value: 366, unit: 'days' } })).toEqual([]);
  });

  it('throws all of it as one error the API can answer with', () => {
    expect(() => assertValidSimulation(building, config([{ id: 'x', type: 'equipment', nodeId: 'nope' }]), WINTER)).toThrow(SimulationInputError);
    try {
      assertValidSimulation(building, config([{ id: 'x', type: 'equipment', nodeId: 'nope' }]), WINTER);
    } catch (err) {
      expect((err as SimulationInputError).issues).toEqual([{ itemId: 'x', field: 'nodeId', message: 'This building has no equipment with the id "nope".' }]);
    }
  });
});

describe('the controls', () => {
  const defs = controlDefs({ boilerCount: 8, evChargerCount: 6, loopLowF: 65, loopHighF: 90, heatingSetpointF: 70, coolingSetpointF: 74 });

  it('every control has a range that holds its default, and says how overlapping items combine', () => {
    expect(defs.map((d) => d.key)).toEqual([
      'boilersOut', 'heatRejectionPct', 'extraEvChargers', 'occupancy.hotel', 'occupancy.homes', 'occupancy.shops',
      'setpoint.loopLowF', 'setpoint.loopHighF', 'setpoint.heatingF', 'setpoint.coolingF',
    ]);
    for (const d of defs) {
      expect(d.min, d.key).toBeLessThan(d.max);
      expect(d.default, d.key).toBeGreaterThanOrEqual(d.min);
      expect(d.default, d.key).toBeLessThanOrEqual(d.max);
      expect(['add', 'multiply', 'last']).toContain(d.combine);
      expect(d.label.length).toBeGreaterThan(3);
    }
  });

  it('the setpoint ranges cannot cross each other or the heat pumps’ limits', () => {
    const of = (key: string) => defs.find((d) => d.key === key)!;
    expect(of('setpoint.loopLowF').max).toBeLessThan(of('setpoint.loopHighF').min);
    expect(of('setpoint.heatingF').max).toBeLessThanOrEqual(of('setpoint.coolingF').min);
    expect(of('setpoint.loopLowF').min).toBeGreaterThan(45);
    expect(of('setpoint.loopHighF').max).toBeLessThan(105);
  });
});

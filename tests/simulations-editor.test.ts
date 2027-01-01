/**
 * The pure logic behind the "saved simulations" and "create / edit" screens:
 * the draft a person edits and what is sent for it, the checks shown next to
 * the fields, the search over equipment and sensors, what the 3D view marks,
 * and the small helpers of the list.
 */
import { describe, expect, it } from 'vitest';
import {
  catalogIssues, controlStart, draftIssues, draftOf, draftPayload, draftWhenLabel, emptyDraft, formSlot, itemSlot, newItem, newItemId, placeIssues, placelessLabel, plainMessage,
  sameDraft, seattleToday, sensorStart, trippedLimit, windowSummary, type Draft, type DraftItem,
} from '@/components/simulations/editor/draft';
import { placeLabel, searchCatalog, searchIndex } from '@/components/simulations/editor/search';
import { boundsOf, catalogIndex, marksOfItem, sceneMarks } from '@/components/simulations/editor/sceneMarks';
import { editedSinceLastRun, missingStarters, namesInWords } from '@/components/simulations/manage/starters';
import { groupChips, timeAgo } from '@/components/simulations/shared';
import { simulationCatalog } from '@/lib/simulations/catalog';
import { STARTER_SIMULATIONS } from '@/lib/simulations/starters';
import { SimulationUpdateSchema, type ItemChip, type RunHeader, type SimulationItem } from '@/lib/simulations/types';
import { simulationIssues } from '@/lib/simulations/validate';
import { BOILERS_ARIA, BOILERS_ARTE, FREEZER, FROM_NOW_48H, GENERATOR, PRODUCE, WINTER, building } from './simulations-helpers';

const catalog = simulationCatalog(building);
const draft = (items: DraftItem[], more: Partial<Draft> = {}): Draft => ({ ...emptyDraft(WINTER), name: 'A test', items, ...more });
const whole = { kind: 'whole' } as const;

describe('the draft of a simulation', () => {
  it('starts empty: from now, 48 hours, no items', () => {
    const d = emptyDraft(WINTER);
    expect(d).toMatchObject({ name: '', description: '', start: 'now', lengthValue: 48, lengthUnit: 'hours', items: [] });
    expect(d.date).toBe('2026-12-30'); // 4 am in Seattle on the 30th
    expect(seattleToday(Date.UTC(2026, 11, 30, 5))).toBe('2026-12-29'); // still the evening before in Seattle
  });

  it('round-trips every starter simulation: draft → payload is what was saved', () => {
    for (const starter of STARTER_SIMULATIONS) {
      const d = draftOf({ name: starter.name, description: starter.description, window: starter.window, items: starter.items }, WINTER);
      const { payload, issues } = draftPayload(d);
      expect(issues).toEqual([]);
      expect(payload).toEqual({ name: starter.name, description: starter.description, window: starter.window, items: starter.items });
      expect(SimulationUpdateSchema.safeParse(payload).success).toBe(true);
    }
  });

  it('round-trips every kind of item, with spans typed in days or hours', () => {
    const items: SimulationItem[] = [
      { id: 'w', type: 'weather', design: 'heat-wave', offsetF: -3 },
      { id: 'w2', type: 'weather', offsetF: 5, when: { kind: 'range', startHours: 72, durationHours: 36 } },
      { id: 'e', type: 'equipment', nodeId: BOILERS_ARIA, units: 1, when: { kind: 'tonight' } },
      { id: 'e2', type: 'equipment', nodeId: GENERATOR },
      { id: 'u', type: 'utility', utility: 'gas', when: { kind: 'range', startHours: 0, durationHours: 6 } },
      { id: 's', type: 'sensor', sensorId: FREEZER, reading: { kind: 'value', value: 12.5 } },
      { id: 's2', type: 'sensor', sensorId: PRODUCE, reading: { kind: 'offline' } },
      { id: 'c', type: 'control', control: 'setpoint.loopLowF', value: 62 },
    ];
    const window = { start: { kind: 'date' as const, date: '2026-01-01' }, length: { value: 3, unit: 'months' as const } };
    const d = draftOf({ name: 'All kinds', description: '', window, items }, WINTER);
    expect(d.items[1].when).toEqual({ kind: 'range', start: 3, startUnit: 'days', duration: 36, durationUnit: 'hours' });
    expect(d.items[4].when).toEqual({ kind: 'range', start: 0, startUnit: 'hours', duration: 6, durationUnit: 'hours' });
    expect(draftPayload(d)).toEqual({ payload: { name: 'All kinds', window, items }, issues: [] });
  });

  it('names the empty fields instead of sending them', () => {
    const d = draft([
      { id: 'c', type: 'control', control: 'boilersOut', value: null, when: whole },
      { id: 's', type: 'sensor', sensorId: FREEZER, offline: false, value: null, when: whole },
      { id: 'e', type: 'equipment', nodeId: BOILERS_ARIA, units: null, when: { kind: 'range', start: null, startUnit: 'hours', duration: 4, durationUnit: 'hours' } },
      { id: 's2', type: 'sensor', sensorId: PRODUCE, offline: true, value: null, when: whole }, // offline needs no value
    ], { lengthValue: null });
    const { payload, issues } = draftPayload(d);
    expect(payload).toBeNull();
    expect(issues.map((i) => [i.itemId, i.field])).toEqual([[null, 'window.length.value'], ['c', 'value'], ['s', 'reading.value'], ['e', 'when']]);
    expect(issues.every((i) => i.message.length > 10)).toBe(true);
  });

  it('trims the name and leaves an empty description out', () => {
    const { payload } = draftPayload(draft([], { name: '  Gas off  ', description: '   ' }));
    expect(payload).toEqual({ name: 'Gas off', window: FROM_NOW_48H, items: [] });
  });

  it('a days span is sent in hours', () => {
    const { payload } = draftPayload(draft([{ id: 'u', type: 'utility', utility: 'water', when: { kind: 'range', start: 2, startUnit: 'days', duration: 12, durationUnit: 'hours' } }]));
    expect(payload?.items[0].when).toEqual({ kind: 'range', startHours: 48, durationHours: 12 });
  });
});

describe('checks shown while editing', () => {
  it('a valid draft has none', () => {
    const d = draft([newItem({ type: 'equipment', nodeId: BOILERS_ARTE }, [], catalog), newItem({ type: 'weather' }, [], catalog)]);
    expect(draftIssues(d, building, WINTER)).toEqual([]);
    expect(draftIssues(d, null, WINTER, catalog)).toEqual([]);
    expect(draftIssues(d, null, WINTER)).toEqual([]);
  });

  it('says what the server would say, next to the same item and field', () => {
    const d = draft([
      { id: 'c', type: 'control', control: 'boilersOut', value: 99, when: whole },
      { id: 'e', type: 'equipment', nodeId: BOILERS_ARIA, units: 5, when: whole },
      { id: 'late', type: 'utility', utility: 'gas', when: { kind: 'range', start: 3, startUnit: 'days', duration: 1, durationUnit: 'hours' } },
      { id: 'w', type: 'weather', design: null, offsetF: null, when: whole },
    ]);
    const { payload } = draftPayload(d);
    const server = simulationIssues(building, { window: payload!.window, items: payload!.items }, WINTER);
    expect(server.length).toBe(4);
    expect(draftIssues(d, building, WINTER)).toEqual(server);
    expect(server.find((i) => i.itemId === 'c')).toMatchObject({ field: 'value', message: 'Boilers out of service must be from 0 to 8 boilers.' });
  });

  it('without the building, the catalog answers for controls, units and unknown ids — in the same words', () => {
    const items: SimulationItem[] = [
      { id: 'c', type: 'control', control: 'boilersOut', value: 99 },
      { id: 'c2', type: 'control', control: 'extraEvChargers', value: 1.5 },
      { id: 'e', type: 'equipment', nodeId: BOILERS_ARIA, units: 5 },
      { id: 'e2', type: 'equipment', nodeId: GENERATOR, units: 1 },
      { id: 'e3', type: 'equipment', nodeId: 'nope' },
      { id: 's', type: 'sensor', sensorId: 'nope', reading: { kind: 'offline' } },
    ];
    expect(catalogIssues(items, catalog)).toEqual(simulationIssues(building, { window: FROM_NOW_48H, items }, WINTER));
  });

  it('reports a value outside the contract with the item it belongs to', () => {
    const d = draft([{ id: 'w', type: 'weather', design: 'cold-snap', offsetF: 80, when: whole }], { name: '' });
    const issues = draftIssues(d, building, WINTER);
    expect(issues).toContainEqual({ itemId: null, field: 'name', message: 'Give the simulation a name' });
    expect(issues.find((i) => i.itemId === 'w')).toMatchObject({ field: 'offsetF' });
  });

  it('reports every item that is wrong at once, not only the first kind of mistake', () => {
    const d = draft([
      { id: 'w', type: 'weather', design: 'cold-snap', offsetF: 80, when: whole }, // outside the contract
      { id: 'c', type: 'control', control: 'boilersOut', value: 99, when: whole }, // outside what the building has
    ]);
    for (const issues of [draftIssues(d, building, WINTER), draftIssues(d, null, WINTER, catalog)]) {
      expect(issues.map((i) => [i.itemId, i.field])).toEqual([['w', 'offsetF'], ['c', 'value']]);
    }
    const placed = placeIssues(draftIssues(d, building, WINTER), ['w', 'c']);
    expect(placed.items.get('w')).toEqual({ offsetF: ['This must be at most 40.'] });
    expect(placed.items.get('c')).toEqual({ value: ['Boilers out of service must be from 0 to 8 boilers.'] });
  });

  it('says one thing about a window that is too long, not two', () => {
    const issues = draftIssues(draft([], { lengthValue: 400, lengthUnit: 'days' }), building, WINTER);
    expect(issues.length).toBe(1);
    expect(issues[0].message).toContain('366 days');
  });

  it('puts the schema library\'s wording into plain words', () => {
    expect(plainMessage('Too big: expected number to be <=40')).toBe('This must be at most 40.');
    expect(plainMessage('Too small: expected number to be >=-40')).toBe('This must be at least −40.');
    expect(plainMessage('Too small: expected number to be >0')).toBe('This must be more than 0.');
    expect(plainMessage('Boilers out of service must be from 0 to 8 boilers.')).toBe('Boilers out of service must be from 0 to 8 boilers.');
  });

  it('reports a window that is too long', () => {
    expect(draftIssues(draft([], { lengthValue: 400, lengthUnit: 'days' }), building, WINTER)[0]).toMatchObject({ itemId: null, field: 'window.length.value' });
    expect(draftIssues(draft([], { lengthValue: 2.5 }), building, WINTER)[0]).toMatchObject({ itemId: null, field: 'window.length.value', message: 'The length is a whole number' });
  });

  it('places each sentence once, under the field it names', () => {
    expect([itemSlot('reading.value'), itemSlot('value'), itemSlot('when.startHours'), itemSlot('units'), itemSlot('nodeId'), itemSlot(null)])
      .toEqual(['value', 'value', 'when', 'units', 'item', 'item']);
    expect([formSlot('name'), formSlot('window.length.value'), formSlot('window'), formSlot('items'), formSlot(null)]).toEqual(['name', 'window', 'window', 'general', 'general']);
    const placed = placeIssues([
      { itemId: 'a', field: 'value', message: 'Too high.' },
      { itemId: 'a', field: 'value', message: 'Too high.' }, // the server repeating what the page already says
      { itemId: 'a', field: 'when', message: 'Too late.' },
      { itemId: 'gone', field: 'value', message: 'About an item that was removed.' },
      { itemId: null, field: 'window', message: 'Too long.' },
      { itemId: null, field: null, message: 'Something else.' },
    ], ['a', 'b']);
    expect(placed.count).toBe(5);
    expect(placed.items.get('a')).toEqual({ value: ['Too high.'], when: ['Too late.'] });
    expect(placed.items.has('b')).toBe(false);
    expect(placed.form).toEqual({ name: [], description: [], window: ['Too long.'], general: ['About an item that was removed.', 'Something else.'] });
  });
});

describe('adding items', () => {
  it('gives each new item an id of its own', () => {
    expect(newItemId('equipment', [])).toBe('equipment-1');
    expect(newItemId('equipment', [{ id: 'equipment-1' }, { id: 'equipment-3' }])).toBe('equipment-2');
    const a = newItem({ type: 'control' }, [], catalog);
    const b = newItem({ type: 'control' }, [a], catalog);
    expect([a.id, b.id]).toEqual(['control-1', 'control-2']);
    expect(/^[A-Za-z0-9_-]{1,40}$/.test(b.id)).toBe(true);
  });

  it('starts a control where it changes something, and picks one the simulation does not have yet', () => {
    const a = newItem({ type: 'control' }, [], catalog);
    const b = newItem({ type: 'control' }, [a], catalog);
    expect(a).toMatchObject({ type: 'control', control: 'boilersOut', value: 1 });
    expect(b).toMatchObject({ type: 'control', control: 'heatRejectionPct', value: 100 });
    expect(controlStart(catalog.controls.find((c) => c.key === 'extraEvChargers')!)).toBe(1);
  });

  it('starts a utility with the first one not yet lost, and a sensor in the middle of its usual range', () => {
    const a = newItem({ type: 'utility' }, [], catalog);
    const b = newItem({ type: 'utility' }, [a], catalog);
    expect([a, b].map((i) => i.type === 'utility' && i.utility)).toEqual(['electricity', 'gas']);
    const sensor = catalog.sensors.find((s) => s.id === PRODUCE)!;
    expect(newItem({ type: 'sensor', sensorId: PRODUCE }, [], catalog)).toMatchObject({ offline: false, value: sensorStart(sensor) });
    expect(sensorStart({ min: 0, max: 800 })).toBe(400);
    expect(sensorStart({ min: 0, max: 1 })).toBe(0.5);
  });

  it('every new item is valid as it is', () => {
    const items: DraftItem[] = [];
    for (const what of [{ type: 'weather' }, { type: 'utility' }, { type: 'control' }, { type: 'equipment', nodeId: GENERATOR }, { type: 'sensor', sensorId: FREEZER }] as const) {
      items.push(newItem(what, items, catalog));
    }
    expect(draftIssues(draft(items), building, WINTER)).toEqual([]);
  });
});

describe('words', () => {
  it('says the window as it would run now, and the resolution of the results', () => {
    const short = windowSummary(emptyDraft(WINTER), WINTER);
    expect(short).toMatchObject({ ok: true, hours: 48 });
    expect(short.span).toBe('Each run starts when it is run — now that is Wed 30 Dec, 4 am, to Fri 1 Jan, 4 am 2027 (Seattle time): 48 hours.');
    expect(short.resolution).toContain('every 15 minutes');

    const quarter = windowSummary({ start: 'date', date: '2026-01-01', lengthValue: 3, lengthUnit: 'months' }, WINTER);
    expect(quarter.span).toBe('From midnight, 1 Jan 2026, to Wed 1 Apr, 12 am 2026 (Seattle time): 90 days.');
    expect(quarter.resolution).toContain('hour by hour');
    expect(windowSummary({ start: 'now', date: '', lengthValue: 200, lengthUnit: 'days' }, WINTER).resolution).toContain('day by day');
  });

  it('says what is wrong with a window that cannot run', () => {
    expect(windowSummary({ start: 'now', date: '', lengthValue: null, lengthUnit: 'hours' }, WINTER)).toMatchObject({ ok: false, hours: null });
    expect(windowSummary({ start: 'date', date: '', lengthValue: 3, lengthUnit: 'days' }, WINTER)).toMatchObject({ ok: false });
    const long = windowSummary({ start: 'now', date: '', lengthValue: 13, lengthUnit: 'months' }, WINTER);
    expect(long.ok).toBe(false);
    expect(long.span).toContain('366 days');
  });

  it('says when an item applies', () => {
    expect(draftWhenLabel(whole)).toBe('The whole simulation');
    expect(draftWhenLabel({ kind: 'tonight' })).toBe('The first night, 8 pm to 8 am');
    expect(draftWhenLabel({ kind: 'range', start: 3, startUnit: 'days', duration: 12, durationUnit: 'hours' })).toBe('Starts after 3 days, lasts 12 h');
    expect(draftWhenLabel({ kind: 'range', start: null, startUnit: 'hours', duration: 12, durationUnit: 'hours' })).toBe('Part of it');
  });

  it('names what has no place in the building', () => {
    const label = (item: DraftItem) => placelessLabel(item, catalog);
    expect(label({ id: 'w', type: 'weather', design: 'cold-snap', offsetF: null, when: whole })).toBe('Cold snap');
    expect(label({ id: 'w', type: 'weather', design: 'heat-wave', offsetF: -4, when: whole })).toBe('Heat wave, −4 °F');
    expect(label({ id: 'w', type: 'weather', design: null, offsetF: 5, when: whole })).toBe('Outdoor +5 °F');
    expect(label({ id: 'w', type: 'weather', design: null, offsetF: null, when: whole })).toBe('Weather');
    expect(label({ id: 'c', type: 'control', control: 'boilersOut', value: 2, when: whole })).toBe('2 boilers out');
    expect(label({ id: 'c', type: 'control', control: 'boilersOut', value: null, when: whole })).toBe('Boilers out of service');
    expect(label({ id: 'u', type: 'utility', utility: 'gas', when: whole })).toBe('Gas supply lost');
    expect(label({ id: 'e', type: 'equipment', nodeId: BOILERS_ARIA, units: null, when: whole })).toBeNull();
  });

  it('compares drafts by what they hold', () => {
    const a = draft([newItem({ type: 'weather' }, [], catalog)]);
    expect(sameDraft(a, structuredClone(a))).toBe(true);
    expect(sameDraft(a, { ...a, name: 'Another' })).toBe(false);
  });
});

describe('what a sensor value would trip', () => {
  const zone = catalog.sensors.find((s) => s.id === PRODUCE)!; // warning above 80, critical from 85, warning below 62, critical from 57

  it('the catalog gives the levels', () => {
    expect(zone.alarmLimits.map((l) => `${l.severity} ${l.direction} ${l.value}`)).toEqual(['warning above 80', 'critical above 85', 'warning below 62', 'critical below 57']);
  });

  it('nothing inside the levels, the worst level at or past them', () => {
    expect(trippedLimit(70, zone.alarmLimits)).toBeNull();
    expect(trippedLimit(82, zone.alarmLimits)).toMatchObject({ severity: 'warning', direction: 'above' });
    expect(trippedLimit(85, zone.alarmLimits)).toMatchObject({ severity: 'critical', direction: 'above' });
    expect(trippedLimit(60, zone.alarmLimits)).toMatchObject({ severity: 'warning', direction: 'below' });
    expect(trippedLimit(40, zone.alarmLimits)).toMatchObject({ severity: 'critical', direction: 'below' });
    expect(trippedLimit(1e6, [])).toBeNull();
  });
});

describe('search over equipment and sensors', () => {
  const index = searchIndex(catalog);

  it('indexes every piece of equipment and every sensor', () => {
    expect(index.filter((e) => e.kind === 'equipment').length).toBe(catalog.equipment.reduce((n, g) => n + g.nodes.length, 0));
    expect(index.filter((e) => e.kind === 'sensor').length).toBe(catalog.sensors.length);
  });

  it('finds by the words of a name, in any order and case, equipment first', () => {
    const { hits, total } = searchCatalog(index, 'BOILERS arte');
    expect(total).toBe(hits.length);
    expect(hits.map((h) => h.name)).toContain('Arte Roof Boilers B-3/4');
    expect(hits.every((h) => /boilers/i.test(h.text) && /arte/i.test(h.text))).toBe(true);
    expect(searchCatalog(index, 'arte roof boilers').hits[0]).toMatchObject({ kind: 'equipment', id: BOILERS_ARTE });
    expect(searchCatalog(index, 'Arte Roof B').hits[0].id).toBe(BOILERS_ARTE); // a name that starts with the query comes first
  });

  it('finds by system and place, by id, and caps the list while counting everything', () => {
    const garage = searchCatalog(index, 'fire garage');
    expect(garage.total).toBeGreaterThan(0);
    expect(garage.hits.every((h) => /fire/i.test(h.text) && /garage/i.test(h.text))).toBe(true);
    expect(searchCatalog(index, FREEZER).hits.map((h) => h.id)).toEqual([FREEZER]);
    const many = searchCatalog(index, 'sensor', 5);
    expect(many.hits.length).toBe(5);
    expect(many.total).toBe(catalog.sensors.length);
  });

  it('nothing for an empty query or one that matches nothing', () => {
    expect(searchCatalog(index, '   ')).toEqual({ hits: [], total: 0 });
    expect(searchCatalog(index, 'zeppelin hangar')).toEqual({ hits: [], total: 0 });
  });

  it('names a place without saying it twice', () => {
    expect(placeLabel('Arte Tower', 'Arte Tower Roof')).toBe('Arte Tower Roof');
    expect(placeLabel('Aria Tower — 1 Hotel Seattle', 'Level 12')).toBe('Aria Tower · Level 12');
    expect(placeLabel(null, 'P2')).toBe('P2');
    expect(placeLabel('Garage', null)).toBe('Garage');
  });
});

describe('what the 3D view marks', () => {
  const index = catalogIndex(catalog);
  const items: DraftItem[] = [
    { id: 'w', type: 'weather', design: 'cold-snap', offsetF: null, when: whole },
    { id: 'e', type: 'equipment', nodeId: BOILERS_ARTE, units: null, when: whole },
    { id: 'e-again', type: 'equipment', nodeId: BOILERS_ARTE, units: 1, when: { kind: 'tonight' } },
    { id: 's', type: 'sensor', sensorId: FREEZER, offline: false, value: 12, when: whole },
    { id: 's-off', type: 'sensor', sensorId: PRODUCE, offline: true, value: null, when: whole },
    { id: 'u', type: 'utility', utility: 'gas', when: whole },
    { id: 'c', type: 'control', control: 'boilersOut', value: 2, when: whole },
    { id: 'ghost', type: 'equipment', nodeId: 'not-there', units: null, when: whole },
  ];
  const marks = sceneMarks(items, catalog, index);

  it('one mark per place, at the position the catalog gives, naming what the item does', () => {
    const node = index.nodes.get(BOILERS_ARTE)!;
    expect(marks.find((m) => m.key === `node:${BOILERS_ARTE}`)).toEqual({
      key: `node:${BOILERS_ARTE}`, kind: 'node', id: BOILERS_ARTE, itemIds: ['e', 'e-again'], name: node.name, detail: 'out of service', ...node.position,
    });
    expect(marks.find((m) => m.id === FREEZER)).toMatchObject({ kind: 'sensor', itemIds: ['s'], detail: 'reads 12 °F' });
    expect(marks.find((m) => m.id === PRODUCE)).toMatchObject({ detail: 'not reporting' });
  });

  it('a lost utility marks where the supply enters; weather, controls and unknown equipment mark nothing', () => {
    const gas = catalog.utilities.find((u) => u.utility === 'gas')!;
    expect(gas.sources.length).toBeGreaterThan(0);
    expect(marksOfItem(marks, 'u').map((m) => m.id)).toEqual(gas.sources.map((s) => s.id));
    expect(marksOfItem(marks, 'u')[0].detail).toBe('gas supply lost');
    for (const id of ['w', 'c', 'ghost']) expect(marksOfItem(marks, id)).toEqual([]);
    expect(marks.length).toBe(3 + gas.sources.length);
  });

  it('frames the marks: a sphere that holds them all, never smaller than a room', () => {
    expect(boundsOf([])).toBeNull();
    expect(boundsOf([{ x: 10, y: 20, z: 30 }])).toEqual({ centre: [10, 20, 30], radius: 45, axis: null, tall: false });
    const bounds = boundsOf(marks)!;
    for (const m of marks) expect(Math.hypot(m.x - bounds.centre[0], m.y - bounds.centre[1], m.z - bounds.centre[2])).toBeLessThanOrEqual(bounds.radius);
    const riser = boundsOf([{ x: 0, y: 0, z: 0 }, { x: 5, y: 300, z: 0 }])!;
    expect(riser.tall).toBe(true);
    expect(riser.axis).toBeNull();
    const row = boundsOf([{ x: -100, y: 0, z: 0 }, { x: 100, y: 0, z: 0 }])!;
    expect(row.axis![0]).toBeCloseTo(1);
    expect(row.axis![1]).toBeCloseTo(0);
  });
});

describe('the list of saved simulations', () => {
  it('knows which starters are missing, in their usual order', () => {
    const all = STARTER_SIMULATIONS.map((s) => ({ starterKey: s.starterKey as string | null }));
    expect(missingStarters(all)).toEqual([]);
    expect(missingStarters([...all.slice(0, 2), { starterKey: null }, ...all.slice(4)]).map((m) => m.starterKey)).toEqual([STARTER_SIMULATIONS[2].starterKey, STARTER_SIMULATIONS[3].starterKey]);
    expect(missingStarters([]).length).toBe(6);
    expect(missingStarters([])[0].name).toBe(STARTER_SIMULATIONS[0].name);
  });

  it('joins names in words', () => {
    expect([namesInWords([]), namesInWords(['A']), namesInWords(['A', 'B']), namesInWords(['A', 'B', 'C'])]).toEqual(['', 'A', 'A and B', 'A, B and C']);
  });

  it('knows a simulation was edited after its last run', () => {
    const lastRun = { configUpdatedAt: '2026-01-01T00:00:00.000Z' } as RunHeader;
    expect(editedSinceLastRun({ updatedAt: '2026-01-01T00:00:00.000Z', lastRun })).toBe(false);
    expect(editedSinceLastRun({ updatedAt: '2026-01-02T00:00:00.000Z', lastRun })).toBe(true);
    expect(editedSinceLastRun({ updatedAt: '2026-01-02T00:00:00.000Z', lastRun: null })).toBe(false);
  });

  it('groups chips by kind in a fixed order', () => {
    const chip = (itemId: string, type: ItemChip['type']): ItemChip => ({ itemId, type, label: itemId, when: null });
    const groups = groupChips([chip('c1', 'control'), chip('w', 'weather'), chip('c2', 'control'), chip('s', 'sensor')]);
    expect(groups.map((g) => [g.type, g.chips.map((c) => c.itemId)])).toEqual([['weather', ['w']], ['sensor', ['s']], ['control', ['c1', 'c2']]]);
  });

  it('says how long ago in plain words', () => {
    const at = (ms: number) => new Date(WINTER - ms).toISOString();
    expect([timeAgo(at(20_000), WINTER), timeAgo(at(12 * 60_000), WINTER), timeAgo(at(3 * 3_600_000), WINTER), timeAgo(at(26 * 3_600_000), WINTER), timeAgo(at(5 * 86_400_000), WINTER)])
      .toEqual(['just now', '12 min ago', '3 h ago', '1 day ago', '5 days ago']);
    expect(timeAgo(at(90 * 86_400_000), WINTER)).toBe('Oct 1, 2026');
    expect(timeAgo('not a date', WINTER)).toBe('');
  });
});

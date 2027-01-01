/**
 * The second bundled building: Newmark Tower (1415 2nd Ave) with the Target
 * store under it (1401 2nd Ave) and the garage — one property under one
 * management. The configuration must be sound, tied to its public records, and
 * kept apart from 2200 Westlake.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { isCommercialSensor } from '@/data/telemetry';
import { getBundledBuilding, listBundledBuildings } from '@/lib/bundledBuildings';
import { FEED_BUILDING_IDS } from '@/lib/integrations/connectors';
import { hasPlantModel } from '@/lib/model';
import { getRealWorldSite, type RealWorldSite } from '@/lib/realworld/site';
import { combineEnergyRecords, fetchEnergy, fetchIncidents, fetchPermits, fetchWeather } from '@/lib/realworld/sources';
import type { EnergyRecord } from '@/lib/realworld/types';
import { SensorType } from '@/types';
import { newmark, westlake } from './helpers';

const sensors = newmark.floors.flatMap((f) => f.sensors);
const nodes = newmark.systems.flatMap((s) => s.nodes);
const pipes = newmark.systems.flatMap((s) => s.pipes);

function inside([x, z]: [number, number], poly: [number, number][]): boolean {
  let c = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const [xi, zi] = poly[i];
    const [xj, zj] = poly[j];
    if (zi > z !== zj > z && x < ((xj - xi) * (z - zi)) / (zj - zi) + xi) c = !c;
  }
  return c;
}

describe('the building', () => {
  it('ships with the app beside 2200 Westlake', () => {
    expect(listBundledBuildings().map((b) => b.id)).toEqual(['2200-westlake', 'newmark-tower']);
    expect(getBundledBuilding('newmark-tower')).toMatchObject({ name: 'Newmark Tower', address: '1415 2nd Ave, Seattle, WA 98101', type: 'mixed-use' });
  });

  it('is three structures: the tower, the store and the garage', () => {
    expect(newmark.structures?.map((s) => [s.id, s.kind, s.address])).toEqual([
      ['nmk', 'tower', '1415 2nd Ave'],
      ['tgt', 'podium', '1401 2nd Ave'],
      ['gar', 'parking', 'Below 1401–1415 2nd Ave'],
    ]);
    for (const floor of newmark.floors) expect(['nmk', 'tgt', 'gar']).toContain(floor.structureId);
  });

  it('has the floor area the city records: 103,000 sq ft of store, about 174,400 of homes, 45,590 of parking', () => {
    const area = (structureId: string, type: string) =>
      newmark.floors.filter((f) => f.structureId === structureId && f.type === type).reduce((n, f) => n + f.sqft, 0);
    expect(area('tgt', 'retail')).toBe(103000);
    expect(area('gar', 'parking')).toBe(45590);
    expect(Math.abs(area('nmk', 'residential') - 174428)).toBeLessThan(100);
  });

  it('has 24 storeys above the street: three of store, the amenity level and twenty of homes numbered 5–25 without 13', () => {
    const storeys = newmark.floors.filter((f) => f.type !== 'parking' && f.type !== 'mechanical');
    expect(storeys).toHaveLength(24);
    const homes = newmark.floors.filter((f) => f.type === 'residential').map((f) => f.number - 100);
    expect(homes).toHaveLength(20);
    expect(homes[0]).toBe(5);
    expect(homes[homes.length - 1]).toBe(25);
    expect(homes).not.toContain(13);
  });

  it('stacks its floors without gaps or overlaps inside each structure', () => {
    for (const id of ['nmk', 'gar']) {
      const stack = newmark.floors.filter((f) => f.structureId === id).sort((a, b) => a.elevation! - b.elevation!);
      for (let i = 1; i < stack.length; i++) expect(stack[i].elevation).toBeCloseTo(stack[i - 1].elevation! + stack[i - 1].height, 5);
    }
    const store = newmark.floors.filter((f) => f.structureId === 'tgt').sort((a, b) => a.elevation! - b.elevation!);
    for (let i = 1; i < store.length; i++) expect(store[i].elevation).toBeCloseTo(store[i - 1].elevation! + store[i - 1].height, 5);
    // The tower stands on the podium.
    const podiumTop = Math.max(...store.filter((f) => f.type === 'retail').map((f) => f.elevation! + f.height));
    expect(Math.min(...newmark.floors.filter((f) => f.structureId === 'nmk').map((f) => f.elevation!))).toBe(podiumTop);
  });

  it('keeps every sensor inside its own floor, at that floor\'s height', () => {
    for (const floor of newmark.floors) {
      for (const s of floor.sensors) {
        expect(inside([s.position.x, s.position.z], floor.outline), `${s.id} ${s.name}`).toBe(true);
        expect(s.position.y).toBeGreaterThanOrEqual(floor.elevation!);
        expect(s.position.y).toBeLessThanOrEqual(floor.elevation! + floor.height);
      }
    }
  });

  it('has sensors of all eight systems, each with a sane range', () => {
    expect(sensors).toHaveLength(297);
    expect(new Set(sensors.map((s) => s.type))).toEqual(new Set(Object.values(SensorType)));
    for (const s of sensors) expect(s.max, s.id).toBeGreaterThan(s.min);
  });

  it('draws four systems whose lines all join equipment that exists, on floors that exist', () => {
    expect(newmark.systems.map((s) => s.type).sort()).toEqual([SensorType.ELECTRICAL, SensorType.GAS, SensorType.HVAC, SensorType.WATER].sort());
    const nodeIds = new Set(nodes.map((n) => n.id));
    const floorNumbers = new Set(newmark.floors.map((f) => f.number));
    for (const n of nodes) expect(floorNumbers.has(n.floor), n.id).toBe(true);
    for (const p of pipes) {
      expect(nodeIds.has(p.fromNode), p.id).toBe(true);
      expect(nodeIds.has(p.toNode), p.id).toBe(true);
      expect(nodes.find((n) => n.id === p.fromNode)!.systemType).toBe(p.systemType);
      expect(nodes.find((n) => n.id === p.toNode)!.systemType).toBe(p.systemType);
    }
  });

  it('shares no id with 2200 Westlake — sensors, floors, equipment or lines', () => {
    const idsOf = (b: typeof newmark) => [
      ...b.floors.map((f) => f.id), ...b.floors.flatMap((f) => f.sensors.map((s) => s.id)),
      ...b.systems.flatMap((s) => [...s.nodes.map((n) => n.id), ...s.pipes.map((p) => p.id)]),
    ];
    const mine = idsOf(newmark);
    expect(new Set(mine).size).toBe(mine.length);
    const theirs = new Set(idsOf(westlake));
    expect(mine.filter((id) => theirs.has(id))).toEqual([]);
    for (const id of mine) expect(id.startsWith('nmk-')).toBe(true);
  });

  it('gives the store and the garage a commercial day and the homes a residential one', () => {
    for (const floor of newmark.floors) {
      for (const s of floor.sensors) expect(isCommercialSensor(s.id), s.id).toBe(floor.structureId !== 'nmk');
    }
  });

  it('says in the building itself that one management is an assumption', () => {
    expect(String(newmark.structures?.find((s) => s.id === 'nmk')?.facts?.management)).toMatch(/assumption/i);
  });
});

describe('the behaviour model', () => {
  it('is not claimed for a plant it does not describe', () => {
    expect(hasPlantModel('2200-westlake')).toBe(true);
    // No condenser loop, no loop boilers: the Westlake model must not be run on this building.
    expect(hasPlantModel('newmark-tower')).toBe(false);
  });
});

describe('real-world data', () => {
  const base = getRealWorldSite('newmark-tower')!;
  let n = 0;
  const site = (): RealWorldSite => ({ ...base, buildingId: `newmark-test-${++n}` });
  function mockFetch(handler: (url: string) => unknown) {
    const calls: string[] = [];
    vi.stubGlobal('fetch', vi.fn(async (input: string | URL) => {
      const url = decodeURIComponent(String(input)).replace(/\+/g, ' ');
      calls.push(url);
      const body = handler(url);
      if (body === undefined) return new Response('nope', { status: 500 });
      return new Response(JSON.stringify(body), { status: 200 });
    }));
    return calls;
  }
  afterEach(() => vi.unstubAllGlobals());

  it('is configured for both addresses, each tied to its structure, and has feeds', () => {
    expect(base.addresses).toEqual([
      { street: '1415 2nd Ave', structureId: 'nmk', structureName: 'Newmark Tower' },
      { street: '1401 2nd Ave', structureId: 'tgt', structureName: 'Target' },
    ]);
    const structureIds = new Set(newmark.structures?.map((s) => s.id));
    for (const a of base.addresses) expect(structureIds.has(a.structureId!)).toBe(true);
    expect(FEED_BUILDING_IDS).toContain('newmark-tower');
    expect(base.energyRecords.map((r) => r.oseBuildingId)).toEqual(['26984', '34348']);
  });

  it('asks the city about its own addresses only, never about 2200 Westlake', async () => {
    const calls = mockFetch(() => []);
    await Promise.all([fetchIncidents(site()), fetchPermits(site())]);
    expect(calls.length).toBeGreaterThan(0);
    for (const url of calls) {
      expect(url).toMatch(/1415 2nd Av|1415 2ND AV/);
      expect(url).toMatch(/1401 2nd Av|1401 2ND AV/);
      expect(url).not.toMatch(/Terry|Lenora|Westlake/i);
    }
  });

  it('reads the weather for its own grid point and links to its own forecast', async () => {
    const calls = mockFetch((url) => (url.includes('/observations') ? { features: [{ properties: { timestamp: '2027-01-01T00:00:00Z', temperature: { value: 5 } } }] } : { properties: { periods: [] }, features: [] }));
    const result = await fetchWeather(site());
    expect(result.status).toBe('ok');
    expect(calls.some((u) => u.includes('/gridpoints/SEW/124,68/'))).toBe(true);
    expect(result.source.url).toContain('lat=47.6086');
    const other = await fetchWeather({ ...getRealWorldSite('2200-westlake')!, buildingId: `westlake-test-${++n}` });
    expect(other.source.url).toContain('lat=47.6178');
  });

  const record = (over: Partial<EnergyRecord>): EnergyRecord => ({ oseBuildingId: '1', label: 'A', name: 'A', floorAreaSqFt: 100, years: [], ...over });

  it('adds the two records up year by year and keeps each of them', () => {
    const tower = record({
      oseBuildingId: '26984', label: 'Homes', name: 'NEWMARK TOWER', floorAreaSqFt: 174428,
      years: [
        { year: 2024, electricityKwh: 1745717, gasTherms: null, siteEui: 34.1, energyStarScore: 83, ghgTons: 34.94 },
        { year: 2025, electricityKwh: 1807267, gasTherms: null, siteEui: 35.4, energyStarScore: 79, ghgTons: 35.56 },
      ],
    });
    const store = record({
      oseBuildingId: '34348', label: 'Store', name: 'PIKE PLAZA - TARGET STORE', floorAreaSqFt: 103000,
      years: [{ year: 2025, electricityKwh: 1797259, gasTherms: 9945, siteEui: 74.2, energyStarScore: 53, ghgTons: 85.16 }],
    });
    const both = combineEnergyRecords([tower, store]);
    expect(both.records).toEqual([tower, store]);
    expect(both.floorAreaSqFt).toBe(277428);
    expect(both.recordName).toBe('NEWMARK TOWER + PIKE PLAZA - TARGET STORE');
    expect(both.years.map((y) => y.year)).toEqual([2024, 2025]);
    // 2025: both reported. Gas is the store's alone — the tower reports none.
    expect(both.years[1]).toMatchObject({ electricityKwh: 1807267 + 1797259, gasTherms: 9945, energyStarScore: null });
    expect(both.years[1].ghgTons).toBeCloseTo(120.72, 2);
    // Energy per square foot is weighted by floor area, not averaged: (35.4 × 174,428 + 74.2 × 103,000) / 277,428.
    expect(both.years[1].siteEui).toBeCloseTo(49.8, 1);
    // 2024: only the tower reported — its figures stand, and nothing is invented for the store.
    expect(both.years[0]).toMatchObject({ electricityKwh: 1745717, gasTherms: null, siteEui: 34.1 });
  });

  it('passes a single record through untouched, score included', () => {
    const only = record({ years: [{ year: 2025, electricityKwh: 5, gasTherms: 2, siteEui: 60.3, energyStarScore: 96, ghgTons: 1 }] });
    expect(combineEnergyRecords([only])).toEqual({ recordName: 'A', years: only.years, floorAreaSqFt: 100, records: [only] });
  });

  it('fetches both records in one request and tells them apart by their id', async () => {
    const calls = mockFetch(() => [
      { osebuildingid: '26984', datayear: '2025', buildingname: 'NEWMARK TOWER', electricity_kwh: '1807267', propertygfabuildings: '174428', energystarscore: '79' },
      { osebuildingid: '34348', datayear: '2025', buildingname: 'PIKE PLAZA - TARGET STORE', electricity_kwh: '1797259', naturalgas_therms: '9945', propertygfabuildings: '103000', energystarscore: '53' },
    ]);
    const result = await fetchEnergy(site());
    expect(calls).toHaveLength(1);
    expect(calls[0]).toContain("osebuildingid in ('26984','34348')");
    expect(result.status).toBe('ok');
    if (result.status !== 'ok') return;
    expect(result.data.records.map((r) => [r.label, r.years[0].electricityKwh])).toEqual([['Newmark Tower (homes)', 1807267], ['Target store (Pike Plaza)', 1797259]]);
    expect(result.data.years).toEqual([{ year: 2025, electricityKwh: 3604526, gasTherms: 9945, siteEui: null, energyStarScore: null, ghgTons: null }]);
    expect(result.source.cadence).toMatch(/2 records/);
  });

  it('still answers when only one of the two records is published', async () => {
    mockFetch(() => [{ osebuildingid: '34348', datayear: '2025', buildingname: 'PIKE PLAZA - TARGET STORE', electricity_kwh: '1797259', propertygfabuildings: '103000' }]);
    const result = await fetchEnergy(site());
    expect(result.status).toBe('ok');
    if (result.status !== 'ok') return;
    expect(result.data.records).toHaveLength(1);
    expect(result.data.years[0].electricityKwh).toBe(1797259);
  });
});

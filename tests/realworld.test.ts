/** Real-world public data sources: parsing, privacy filter and failure isolation (network mocked). */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { distanceMiles, getRealWorldSite, type RealWorldSite } from '@/lib/realworld/site';
import { fetchEnergy, fetchIncidents, fetchOutages, fetchWeather, incidentCategory } from '@/lib/realworld/sources';

const base = getRealWorldSite('2200-westlake')!;
// Each test uses its own building id so the in-memory cache never carries over.
let n = 0;
const site = (): RealWorldSite => ({ ...base, buildingId: `test-${++n}` });

function mockFetch(handler: (url: string) => unknown) {
  const calls: string[] = [];
  vi.stubGlobal('fetch', vi.fn(async (input: string | URL) => {
    const url = String(input);
    calls.push(url);
    const body = handler(url);
    if (body instanceof Error) throw body;
    if (body === undefined) return new Response('nope', { status: 500 });
    return new Response(JSON.stringify(body), { status: 200 });
  }));
  return calls;
}

afterEach(() => vi.unstubAllGlobals());

describe('site', () => {
  it('knows 2200 Westlake and nothing else', () => {
    expect(base.addresses.map((a) => a.street)).toContain('2125 Terry Ave');
    expect(getRealWorldSite('some-other-building')).toBeNull();
  });
  it('measures distance in miles', () => {
    expect(distanceMiles(47.6178, -122.3383, 47.6178, -122.3383)).toBe(0);
    // Boeing Field weather station is about 6 miles south.
    expect(distanceMiles(47.6178, -122.3383, 47.53, -122.3)).toBeGreaterThan(5);
    expect(distanceMiles(47.6178, -122.3383, 47.53, -122.3)).toBeLessThan(8);
  });
});

describe('fire department responses', () => {
  it.each([
    ['Auto Fire Alarm', 'fire-alarm'],
    ['Automatic Fire Alarm Resd', 'fire-alarm'],
    ['Rescue Elevator', 'elevator-rescue'],
    ['Natural Gas Odor', 'gas'],
    ['Fire in Building', 'fire'],
    ['Investigate Out Of Service', 'other'],
  ])('%s → %s', (type, category) => {
    expect(incidentCategory(type)).toBe(category);
  });

  it.each(['Aid Response', 'Aid Response Yellow', 'Medic Response', 'Medic Response- 7 per Rule', 'Overdose'])(
    'never shows a medical response: %s',
    (type) => expect(incidentCategory(type)).toBeNull(),
  );

  it('asks the city only for non-medical types, maps addresses to structures and drops anything medical that slips through', async () => {
    const calls = mockFetch(() => [
      { incident_number: 'F1', type: 'Rescue Elevator', datetime: '2026-12-20T18:48:00.000', address: '2125 Terry Ave' },
      { incident_number: 'F2', type: 'Aid Response', datetime: '2026-12-19T10:00:00.000', address: '900 Lenora St' },
      { incident_number: 'F3', type: 'Auto Fire Alarm', datetime: '2020-01-01T10:00:00.000', address: '900 LENORA ST' },
      { incident_number: 'F4', type: 'Natural Gas Odor', datetime: '2019-01-01T10:00:00.000', address: '910 Lenora St' },
    ]);
    const result = await fetchIncidents(site());
    expect(result.status).toBe('ok');
    if (result.status !== 'ok') return;
    expect(result.data.items.map((i) => i.id)).toEqual(['F1', 'F3', 'F4']);
    expect(result.data.items[0]).toMatchObject({ structureId: 'aria', category: 'elevator-rescue' });
    expect(result.data.items[1]).toMatchObject({ structureId: 'azur', category: 'fire-alarm' });
    expect(result.data.counts).toMatchObject({ 'fire-alarm': 1, 'elevator-rescue': 1, gas: 1 });
    const where = new URL(calls[0]).searchParams.get('$where') ?? '';
    expect(where).toContain("type like '%Aid%'");
    expect(where).toContain("type like '%Medic%'");
    expect(where).toContain("'2125 Terry Av'"); // the older spelling is queried too
  });
});

describe('each source fails on its own', () => {
  it('reports a failed source as unavailable instead of throwing', async () => {
    mockFetch(() => new Error('network down'));
    const result = await fetchOutages(site());
    expect(result).toMatchObject({ status: 'unavailable', error: 'network down' });
    expect(result.source.name).toMatch(/City Light/);
  });

  it('an HTTP error is unavailable too', async () => {
    mockFetch(() => undefined);
    expect((await fetchEnergy(site())).status).toBe('unavailable');
  });

  it('weather survives a missing forecast and missing alerts', async () => {
    mockFetch((url) => {
      if (url.includes('/observations')) {
        return { features: [
          { properties: { timestamp: '2026-12-30T17:05:00+00:00', textDescription: 'Clear', temperature: { value: 2 }, relativeHumidity: { value: 99.6 }, windSpeed: { value: 10 } } },
          { properties: { timestamp: '2026-12-30T16:05:00+00:00', temperature: { value: 1 } } },
          { properties: { timestamp: '2026-12-30T16:00:00+00:00', temperature: { value: null } } },
        ] };
      }
      return undefined;
    });
    const result = await fetchWeather(site());
    expect(result.status).toBe('ok');
    if (result.status !== 'ok') return;
    expect(result.data).toMatchObject({ tempF: 35.6, humidityPct: 100, windMph: 6, description: 'Clear', forecast: [], alerts: [] });
    expect(result.data.history.map((p) => p.tempF)).toEqual([33.8, 35.6]);
  });
});

describe('outages and energy', () => {
  it('lists only outages within a mile, nearest first', async () => {
    mockFetch(() => [
      { id: 1, latitude: 47.49608, longitude: -122.36356, numPeople: 40, status: 'Dispatched', cause: 'Investigating' },
      { id: 2, latitude: 47.6185, longitude: -122.3375, numPeople: 300, status: 'Crew on site', cause: 'Equipment', startTime: 1798649856000 },
    ]);
    const result = await fetchOutages(site());
    expect(result.status).toBe('ok');
    if (result.status !== 'ok') return;
    expect(result.data.total).toBe(2);
    expect(result.data.customersAffected).toBe(340);
    expect(result.data.nearby.map((o) => o.id)).toEqual(['2']);
    expect(result.data.nearby[0].startedAt).toBe(new Date(1798649856000).toISOString());
  });

  it('reads the yearly benchmarking rows, oldest first', async () => {
    mockFetch(() => [
      { datayear: '2024', buildingname: '2200 WESTLAKE', electricity_kwh: '4740025', naturalgas_therms: '152907', energystarscore: '95', propertygfabuildings: '516407' },
      { datayear: '2025', buildingname: '2200 WESTLAKE', electricity_kwh: '4456359', naturalgas_therms: '159582', siteeui_kbtu_sf: '60.3', energystarscore: '96', totalghgemissions: '923.61', propertygfabuildings: '516407' },
    ]);
    const result = await fetchEnergy(site());
    expect(result.status).toBe('ok');
    if (result.status !== 'ok') return;
    expect(result.data.years).toHaveLength(2);
    expect(result.data.years[1]).toEqual({ year: 2025, electricityKwh: 4456359, gasTherms: 159582, siteEui: 60.3, energyStarScore: 96, ghgTons: 923.61 });
    expect(result.data.years[0].siteEui).toBeNull();
    expect(result.data.floorAreaSqFt).toBe(516407);
  });
});

/** Behaviour model of the plant: physics, inputs and their origins, yearly check and the API (network mocked). */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';
import { getBundledBuilding } from '@/lib/bundledBuildings';
import {
  ASSUMPTIONS, assumptionRows, buildInputs, buildPlant, compareWithReported, generatedOutdoorF, runModel, simulate,
  summariseOrigins, typicalYear, VALIDATION_TOLERANCE_PCT,
  type ModelInputs, type ModelResponse, type ModelRun,
} from '@/lib/model';
import type { EnergyData, SourceResult, WeatherData } from '@/lib/realworld/types';

const HOUR = 3_600_000;
const building = getBundledBuilding('2200-westlake')!;
const plant = buildPlant(building);
/** Noon UTC on 30 December 2026: 4 am in Seattle, a winter night. */
const NOW = Date.UTC(2026, 11, 30, 12);
const SOURCE = { name: 'test source', url: 'https://example.test', cadence: 'never' };

/** Hourly observations for the 40 hours before `now` and an hourly forecast for the 24 after. */
function weatherAround(now: number, tempF = 38): WeatherData {
  const history = Array.from({ length: 41 }, (_, i) => ({ time: new Date(now - (40 - i) * HOUR).toISOString(), tempF: tempF + Math.sin(i / 4) * 3 }));
  const forecast = Array.from({ length: 24 }, (_, i) => ({ time: new Date(now + i * HOUR).toISOString(), tempF: tempF + 1 + Math.sin(i / 4) * 3, precipPct: 20 }));
  return { station: 'KBFI', observedAt: new Date(now).toISOString(), description: 'Cloudy', tempF, humidityPct: 80, windMph: 5, history, forecast, alerts: [] };
}

const ok = <T,>(data: T): SourceResult<T> => ({ status: 'ok', source: SOURCE, fetchedAt: new Date(NOW).toISOString(), data });
const REPORTED: EnergyData = {
  recordName: '2200 WESTLAKE',
  floorAreaSqFt: 516407,
  records: [],
  years: [
    { year: 2024, electricityKwh: 4740025, gasTherms: 152907, siteEui: null, energyStarScore: 95, ghgTons: null },
    { year: 2025, electricityKwh: 4456359, gasTherms: 159582, siteEui: 60.3, energyStarScore: 96, ghgTons: 923.61 },
  ],
};

const constantWeather = (hours: number): ModelInputs => buildInputs({ fromMs: NOW, toMs: NOW + hours * HOUR, weather: null });
const settled = (run: ModelRun) => run.steps[run.steps.length - 1];

describe('plant parameters', () => {
  it('reads structures, uses and floor area from the building configuration', () => {
    expect(plant.structures.map((s) => s.id)).toEqual(['aria', 'arte', 'azur', 'wfm', 'rtl', 'gar']);
    const uses = Object.fromEntries(plant.structures.map((s) => [s.id, s.uses.map((u) => u.kind).sort()]));
    expect(uses).toEqual({
      aria: ['hotel', 'residential'], arte: ['residential', 'retail'], azur: ['residential', 'retail'],
      wfm: ['grocery'], rtl: ['retail'], gar: ['garage'],
    });
    const floorArea = (id: string) => building.floors.filter((f) => f.structureId === id && f.type !== 'mechanical').reduce((s, f) => s + f.sqft, 0);
    for (const s of plant.structures) expect(s.areaSqFt).toBe(floorArea(s.id));
    expect(plant.conditionedSqFt).toBe(plant.structures.filter((s) => s.id !== 'gar').reduce((sum, s) => sum + s.areaSqFt, 0));
  });

  it('keeps every assumption in one table with a label, a unit and a basis', () => {
    const rows = assumptionRows();
    expect(rows.length).toBe(Object.keys(ASSUMPTIONS).length);
    for (const row of rows) {
      expect(row.label.length).toBeGreaterThan(5);
      expect(row.unit.length).toBeGreaterThan(0);
      expect(Number.isFinite(row.value)).toBe(true);
      expect(['record', 'estimate', 'tuned']).toContain(row.basis);
    }
    expect(ASSUMPTIONS.boilerCount.value).toBe(8);
    expect(ASSUMPTIONS.evChargerCount.value).toBe(6);
    expect(buildPlant(building, { boilerCount: 4 }).values.boilerCount).toBe(4);
  });
});

describe('energy conservation', () => {
  const check = (run: ModelRun) => {
    const dtH = run.stepMinutes / 60;
    let stored = 0;
    run.steps.forEach((s, i) => {
      const next = i + 1 < run.steps.length ? run.steps[i + 1].loopSupplyF : run.finalLoopF;
      const flows = (s.heatToLoopKbtuH + s.boilerHeatKbtuH - s.heatFromLoopKbtuH - s.heatRejectedKbtuH) * dtH;
      const change = (next - s.loopSupplyF) * run.loopThermalMassKbtuPerF;
      expect(Math.abs(flows - change)).toBeLessThan(1e-6);
      stored += flows;
      // Gas burnt is the boiler heat over its efficiency; nothing appears from nowhere.
      expect(s.boilerGasThermsH * 100 * plant.values.boilerEfficiency).toBeCloseTo(s.boilerHeatKbtuH, 6);
      expect(s.boilerHeatKbtuH).toBeGreaterThanOrEqual(0);
      expect(s.heatRejectedKbtuH).toBeGreaterThanOrEqual(0);
      // The total electric demand is the structures plus the plant.
      const parts = Object.values(s.structures).reduce((sum, x) => sum + x.electricKw, 0) + s.plantKw;
      expect(s.electricKw).toBeCloseTo(parts, 6);
    });
    expect(stored).toBeCloseTo((run.finalLoopF - run.steps[0].loopSupplyF) * run.loopThermalMassKbtuPerF, 4);
  };

  it('heat into the loop minus heat out equals the change in stored heat, step by step and over a spring month', () => {
    // April: heating at night, cooling by day — boilers, free-floating and rejection all occur.
    const inputs = buildInputs({ fromMs: Date.UTC(2025, 3, 1, 8), toMs: Date.UTC(2025, 4, 1, 8), weather: null });
    const run = simulate(plant, inputs);
    expect(run.steps.some((s) => s.boilerHeatKbtuH > 0)).toBe(true);
    expect(run.steps.some((s) => s.boilerHeatKbtuH === 0 && s.heatRejectedKbtuH === 0)).toBe(true);
    check(run);
  });

  it('still balances with plant out of service and in a heat wave', () => {
    check(simulate(plant, constantWeather(48), { outdoorF: 20, boilersAvailable: 1 }));
    check(simulate(plant, constantWeather(48), { outdoorF: 98, heatRejectionAvailable: 0.25 }));
  });
});

describe('behaviour', () => {
  it('colder weather fires more boilers and burns more gas', () => {
    const at = (outdoorF: number) => settled(simulate(plant, constantWeather(24), { outdoorF }));
    const temps = [55, 45, 35, 25, 15];
    const results = temps.map(at);
    for (let i = 1; i < results.length; i++) {
      expect(results[i].boilersFiring).toBeGreaterThanOrEqual(results[i - 1].boilersFiring);
      expect(results[i].gasThermsH).toBeGreaterThan(results[i - 1].gasThermsH);
      expect(results[i].heatingKbtuH).toBeGreaterThan(results[i - 1].heatingKbtuH);
    }
    expect(results[results.length - 1].boilersFiring).toBeGreaterThan(results[0].boilersFiring);
    expect(results[results.length - 1].boilersFiring).toBeLessThanOrEqual(plant.values.boilerCount);
    // Boilers hold the loop at its low setpoint, and the return comes back colder than the supply.
    expect(results[3].loopSupplyF).toBeCloseTo(plant.values.loopLowF, 6);
    expect(results[3].loopReturnF).toBeLessThan(results[3].loopSupplyF);
  });

  it('warm weather rejects heat and fires no boiler', () => {
    const warm = settled(simulate(plant, constantWeather(48), { outdoorF: 88 }));
    expect(warm.boilersFiring).toBe(0);
    expect(warm.boilerGasThermsH).toBe(0);
    expect(warm.heatRejectedKbtuH).toBeGreaterThan(0);
    expect(warm.coolingKbtuH).toBeGreaterThan(0);
    expect(warm.loopSupplyF).toBeCloseTo(plant.values.loopHighF, 6);
    expect(warm.loopReturnF).toBeGreaterThan(warm.loopSupplyF);
    // Hot water still burns gas in summer.
    expect(warm.hotWaterGasThermsH).toBeGreaterThan(0);
  });

  it('is deterministic', () => {
    const run = () => simulate(plant, buildInputs({ fromMs: NOW - 24 * HOUR, toMs: NOW + 24 * HOUR, weather: weatherAround(NOW) }));
    expect(run()).toEqual(run());
    expect(generatedOutdoorF(NOW)).toBe(generatedOutdoorF(NOW));
  });

  it('generates a believable Seattle year', () => {
    const year = Array.from({ length: 365 * 24 }, (_, h) => generatedOutdoorF(Date.UTC(2025, 0, 1, 8) + h * HOUR));
    const mean = year.reduce((a, b) => a + b, 0) / year.length;
    expect(mean).toBeGreaterThan(50);
    expect(mean).toBeLessThan(56);
    expect(Math.min(...year)).toBeGreaterThan(20);
    expect(Math.max(...year)).toBeLessThan(95);
    const january = generatedOutdoorF(Date.UTC(2025, 0, 15, 20));
    const july = generatedOutdoorF(Date.UTC(2025, 6, 15, 20));
    expect(july).toBeGreaterThan(january + 15);
  });
});

describe('overrides for what-if runs', () => {
  it('boilers out of service let the loop fall and leave heating unmet', () => {
    const base = settled(simulate(plant, constantWeather(48), { outdoorF: 25 }));
    const none = settled(simulate(plant, constantWeather(48), { outdoorF: 25, boilersAvailable: 0 }));
    expect(base.unmetHeatingKbtuH).toBe(0);
    expect(none.boilersFiring).toBe(0);
    expect(none.loopSupplyF).toBeLessThan(plant.values.loopLowF);
    expect(none.loopSupplyF).toBeGreaterThanOrEqual(plant.values.loopTripLowF - 1e-6);
    expect(none.unmetHeatingKbtuH).toBeGreaterThan(0);
    const short = settled(simulate(plant, constantWeather(48), { outdoorF: 15, boilersAvailable: 2 }));
    expect(short.boilersFiring).toBe(2);
  });

  it('extra chargers add garage demand; a scaled-down hotel uses less', () => {
    const inputs = constantWeather(24);
    const base = simulate(plant, inputs);
    const more = simulate(plant, inputs, { evChargers: 12 });
    const quiet = simulate(plant, inputs, { occupancyScale: { hotel: 0.5 } });
    const sum = (run: ModelRun, id: string) => run.steps.reduce((s, x) => s + x.structures[id].electricKw, 0);
    expect(sum(more, 'gar')).toBeGreaterThan(sum(base, 'gar'));
    expect(sum(more, 'aria')).toBe(sum(base, 'aria'));
    expect(sum(quiet, 'aria')).toBeLessThan(sum(base, 'aria'));
    expect(sum(quiet, 'wfm')).toBe(sum(base, 'wfm'));
  });

  it('an outdoor-temperature override changes the run and leaves the inputs alone', () => {
    const inputs = buildInputs({ fromMs: NOW - 6 * HOUR, toMs: NOW, weather: weatherAround(NOW) });
    const before = JSON.stringify(inputs);
    const colder = simulate(plant, inputs, { outdoorOffsetF: -10 });
    const base = simulate(plant, inputs);
    expect(JSON.stringify(inputs)).toBe(before);
    expect(colder.steps[5].outdoorF).toBeCloseTo(base.steps[5].outdoorF - 10, 9);
    expect(settled(colder).gasThermsH).toBeGreaterThan(settled(base).gasThermsH);
  });
});

describe('inputs and their origin', () => {
  it('labels every point: observed is real, the published forecast is forecast, the rest is generated', () => {
    const weather = weatherAround(NOW);
    const inputs = buildInputs({ fromMs: NOW - 48 * HOUR, toMs: NOW + 48 * HOUR, weather });
    const at = (ms: number) => inputs.points.find((p) => p.t === ms)!;
    expect(inputs.stepMinutes).toBe(15);
    expect(inputs.points).toHaveLength(96 * 4 + 1);
    for (const p of inputs.points) expect(['real', 'forecast', 'generated']).toContain(p.origin);

    expect(at(NOW - 47 * HOUR).origin).toBe('generated'); // before the first observation
    expect(at(NOW - 40 * HOUR).origin).toBe('real');
    expect(at(NOW - 10 * HOUR - 30 * 60_000).origin).toBe('real');
    expect(at(NOW).origin).toBe('real');
    expect(at(NOW + 30 * 60_000).origin).toBe('real');      // the latest observation still stands
    expect(at(NOW + 2 * HOUR).origin).toBe('forecast');
    expect(at(NOW + 23 * HOUR).origin).toBe('forecast');
    expect(at(NOW + 30 * HOUR).origin).toBe('generated');   // past the end of the forecast

    // Real values are the readings themselves, interpolated between neighbours.
    expect(at(NOW - 10 * HOUR).outdoorF).toBeCloseTo(weather.history[30].tempF, 9);
    expect(at(NOW - 10 * HOUR + 30 * 60_000).outdoorF).toBeCloseTo((weather.history[30].tempF + weather.history[31].tempF) / 2, 9);
    expect(at(NOW + 5 * HOUR).outdoorF).toBeCloseTo(weather.forecast[5].tempF, 9);

    const summary = summariseOrigins(inputs.points);
    expect(summary.real + summary.forecast + summary.generated).toBe(inputs.points.length);
    expect(summary.overall).toBe('mixed');
    expect(inputs.scheduleOrigin).toBe('generated');
  });

  it('fills a hole in the observations with generated values, without a jump at its edges', () => {
    const weather = weatherAround(NOW);
    // Drop eight hours of observations in the middle.
    weather.history = weather.history.filter((p) => {
      const t = new Date(p.time).getTime();
      return t <= NOW - 20 * HOUR || t >= NOW - 12 * HOUR;
    });
    const inputs = buildInputs({ fromMs: NOW - 30 * HOUR, toMs: NOW, weather });
    const at = (ms: number) => inputs.points.find((p) => p.t === ms)!;
    expect(at(NOW - 21 * HOUR).origin).toBe('real');
    expect(at(NOW - 16 * HOUR).origin).toBe('generated');
    expect(at(NOW - 11 * HOUR).origin).toBe('real');
    for (let i = 1; i < inputs.points.length; i++) {
      expect(Math.abs(inputs.points[i].outdoorF - inputs.points[i - 1].outdoorF)).toBeLessThan(2);
    }
  });

  it('falls back to a fully generated input when there is no weather', () => {
    for (const weather of [null, undefined, { history: [], forecast: [] }]) {
      const inputs = buildInputs({ fromMs: NOW - 24 * HOUR, toMs: NOW + 24 * HOUR, weather });
      expect(inputs.points.every((p) => p.origin === 'generated')).toBe(true);
      expect(inputs.points.every((p) => Number.isFinite(p.outdoorF))).toBe(true);
      expect(summariseOrigins(inputs.points).overall).toBe('generated');
      expect(inputs.points[10].outdoorF).toBe(generatedOutdoorF(inputs.points[10].t));
    }
  });

  it('ignores unusable readings', () => {
    const inputs = buildInputs({
      fromMs: NOW - 2 * HOUR, toMs: NOW,
      weather: { history: [{ time: 'not a date', tempF: 40 }, { time: new Date(NOW).toISOString(), tempF: Number.NaN }], forecast: [] },
    });
    expect(inputs.points.every((p) => p.origin === 'generated')).toBe(true);
  });

  it('schedules stay within 0…1 and homes are busier in the evening than mid-morning', () => {
    const inputs = buildInputs({ fromMs: Date.UTC(2026, 11, 28, 8), toMs: Date.UTC(2027, 0, 4, 8), weather: null });
    for (const p of inputs.points) {
      for (const v of Object.values(p.occupancy)) {
        expect(v).toBeGreaterThanOrEqual(0);
        expect(v).toBeLessThanOrEqual(1);
      }
      expect(p.solar).toBeGreaterThanOrEqual(0);
      expect(p.solar).toBeLessThanOrEqual(1);
    }
    // Tuesday 29 December 2026: 7 pm vs 10 am in Seattle (UTC−8).
    const evening = inputs.points.find((p) => p.t === Date.UTC(2026, 11, 30, 3))!;
    const morning = inputs.points.find((p) => p.t === Date.UTC(2026, 11, 29, 18))!;
    expect(evening.occupancy.residential).toBeGreaterThan(morning.occupancy.residential);
    expect(morning.occupancy.retail).toBeGreaterThan(evening.occupancy.retail);
    expect(evening.solar).toBe(0);
    expect(morning.solar).toBeGreaterThan(0);
  });
});

describe('check against the reported year', () => {
  const annual = typicalYear(plant);

  it('a modelled typical year lands within tolerance of the reported electricity and gas', () => {
    expect(annual.hours).toBe(8760);
    const result = compareWithReported(annual, plant, { year: 2025, electricityKwh: 4456359, gasTherms: 159582, floorAreaSqFt: 516407 });
    expect(result.status).toBe('ok');
    expect(result.tolerancePct).toBe(VALIDATION_TOLERANCE_PCT);
    expect(result.areaScale).toBeCloseTo(516407 / plant.conditionedSqFt, 9);
    for (const line of [result.electricityKwh, result.gasTherms]) {
      expect(line.model).toBeCloseTo(line.modelRaw * result.areaScale, 6);
      expect(line.differencePct).not.toBeNull();
      expect(Math.abs(line.differencePct!)).toBeLessThanOrEqual(VALIDATION_TOLERANCE_PCT);
      expect(line.withinTolerance).toBe(true);
    }
    expect(result.electricityKwh.differencePct).toBeCloseTo(((result.electricityKwh.model - 4456359) / 4456359) * 100, 9);
    expect(result.caveats.join(' ')).toMatch(/scaled to the reported floor area/);
  });

  it('the year adds up: gas is boilers plus hot water, electricity is structures plus plant', () => {
    expect(annual.gasTherms).toBeCloseTo(annual.boilerGasTherms + annual.hotWaterGasTherms, 4);
    const structures = Object.values(annual.electricityKwhByStructure).reduce((a, b) => a + b, 0);
    expect(annual.electricityKwh).toBeCloseTo(structures + annual.plantKwh, 2);
    expect(annual.boilerGasTherms).toBeGreaterThan(0);
    expect(annual.heatRejectedKbtu).toBeGreaterThan(0);
  });

  it('says so when it is off, and when nothing was reported', () => {
    const off = compareWithReported(annual, plant, { year: 2025, electricityKwh: 1_000_000, gasTherms: null, floorAreaSqFt: null });
    expect(off.areaScale).toBe(1);
    expect(off.electricityKwh.withinTolerance).toBe(false);
    expect(off.gasTherms).toMatchObject({ reported: null, differencePct: null, withinTolerance: null });
    const none = compareWithReported(annual, plant, null);
    expect(none.status).toBe('unavailable');
    expect(none.electricityKwh.differencePct).toBeNull();
  });
});

describe('runModel', () => {
  it('returns the window around now with real inputs marked, and the comparison', () => {
    const model = runModel({ building, weather: ok(weatherAround(NOW)), energy: ok(REPORTED), nowMs: NOW + 7 * 60_000 });
    expect(model.nowMs).toBe(NOW);
    expect(model.inputs).toHaveLength(48 * 4 + 1);
    expect(model.outputs).toHaveLength(model.inputs.length);
    expect(model.inputs[0].t).toBe(NOW - 24 * HOUR);
    expect(model.inputs[model.inputs.length - 1].t).toBe(NOW + 24 * HOUR);
    model.outputs.forEach((o, i) => {
      expect(o.t).toBe(model.inputs[i].t);
      expect(o.inputOrigin).toBe(model.inputs[i].origin);
    });
    expect(model.inputs.find((p) => p.t === NOW - HOUR)!.origin).toBe('real');
    expect(model.inputs.find((p) => p.t === NOW + 6 * HOUR)!.origin).toBe('forecast');
    // The forecast stops an hour short of the window: that last hour is generated, and the response says so.
    expect(model.inputs[model.inputs.length - 1].origin).toBe('generated');
    expect(model.weather.status).toBe('mixed');
    expect(model.outputDetail).toMatch(/real outdoor temperature/);
    expect(model.validation).toMatchObject({ status: 'ok', reportedYear: 2025 });
    expect(model.validation.electricityKwh.withinTolerance).toBe(true);
    expect(model.assumptions.length).toBe(Object.keys(ASSUMPTIONS).length);
    expect(model.structures.map((s) => s.id)).toContain('aria');
    // A winter night: boilers on, no heat rejection.
    const now = model.outputs.find((o) => o.t === NOW)!;
    expect(now.boilersFiring).toBeGreaterThan(0);
    expect(now.heatRejectedKbtuH).toBe(0);
    expect(Object.keys(now.structures)).toEqual(model.structures.map((s) => s.id));
  });

  it('says the weather is generated when the source is down, and still models', () => {
    const model = runModel({
      building, nowMs: NOW,
      weather: { status: 'unavailable', source: SOURCE, error: 'HTTP 503' },
      energy: { status: 'unavailable', source: SOURCE, error: 'HTTP 503' },
    });
    expect(model.inputs.every((p) => p.origin === 'generated')).toBe(true);
    expect(model.weather).toMatchObject({ status: 'generated', error: 'HTTP 503', points: { real: 0, forecast: 0 } });
    expect(model.weather.detail).toMatch(/not answering/);
    expect(model.outputDetail).toBe('modelled from generated weather');
    expect(model.validation.status).toBe('unavailable');
    expect(model.outputs.every((o) => Number.isFinite(o.electricKw) && o.electricKw > 0)).toBe(true);
  });
});

// ─── API ─────────────────────────────────────────────────────────────────────

describe('GET /api/model', () => {
  // The source fetchers cache per site in module state: a fresh module graph per test keeps them apart.
  beforeEach(() => vi.resetModules());
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  function mockSources(opts: { weather: boolean; energy: boolean }) {
    const now = Date.now();
    const calls: string[] = [];
    vi.stubGlobal('fetch', vi.fn(async (input: string | URL) => {
      const url = String(input);
      calls.push(url);
      const json = (body: unknown) => new Response(JSON.stringify(body), { status: 200 });
      if (url.includes('api.weather.gov')) {
        if (!opts.weather) return new Response('down', { status: 503 });
        if (url.includes('/observations')) {
          return json({ features: Array.from({ length: 30 }, (_, i) => ({
            properties: { timestamp: new Date(now - i * HOUR - 5 * 60_000).toISOString(), textDescription: 'Cloudy', temperature: { value: 3 + (i % 5) * 0.4 } },
          })) });
        }
        if (url.includes('/forecast/hourly')) {
          return json({ properties: { periods: Array.from({ length: 30 }, (_, i) => ({
            startTime: new Date(Math.floor(now / HOUR) * HOUR + i * HOUR).toISOString(), temperature: 40 + (i % 6), temperatureUnit: 'F',
          })) } });
        }
        return json({ features: [] });
      }
      if (url.includes('data.seattle.gov')) {
        if (!opts.energy) return new Response('down', { status: 500 });
        return json([
          { datayear: '2025', buildingname: '2200 WESTLAKE', electricity_kwh: '4456359', naturalgas_therms: '159582', propertygfabuildings: '516407' },
        ]);
      }
      throw new Error(`unexpected request: ${url}`);
    }));
    return calls;
  }

  async function get(query: string): Promise<{ status: number; body: ModelResponse & { error?: string } }> {
    const { GET } = await import('@/app/api/model/route');
    const res = await GET(new NextRequest(`http://localhost/api/model${query}`));
    return { status: res.status, body: await res.json() };
  }

  it('requires a building, and answers 404 for one without a model', async () => {
    const calls = mockSources({ weather: true, energy: true });
    expect((await get('')).status).toBe(400);
    const missing = await get('?buildingId=some-other-building');
    expect(missing.status).toBe(404);
    expect(missing.body.error).toMatch(/No behaviour model/);
    expect(calls).toHaveLength(0);
  });

  it.each(['0', '-3', '1.5', 'abc', '169'])('rejects hours=%s', async (hours) => {
    mockSources({ weather: true, energy: true });
    expect((await get(`?buildingId=2200-westlake&hours=${hours}`)).status).toBe(400);
  });

  it('serves inputs with origins, outputs, assumptions and the validation', async () => {
    const calls = mockSources({ weather: true, energy: true });
    const { status, body } = await get('?buildingId=2200-westlake');
    expect(status).toBe(200);
    expect(body.buildingId).toBe('2200-westlake');
    expect(body.hours).toBe(24);
    expect(body.inputs).toHaveLength(48 * 4 + 1);
    expect(body.outputs).toHaveLength(body.inputs.length);
    const origins = new Set(body.inputs.map((p) => p.origin));
    expect(origins.has('real')).toBe(true);
    expect(origins.has('forecast')).toBe(true);
    expect(body.inputs.find((p) => p.t === body.nowMs)!.origin).toBe('real');
    expect(body.weather.status).not.toBe('generated');
    expect(body.weather.source?.name).toMatch(/National Weather Service/);
    expect(body.validation.status).toBe('ok');
    expect(body.validation.electricityKwh.reported).toBe(4456359);
    expect(body.validation.gasTherms.withinTolerance).toBe(true);
    expect(body.assumptions.find((a) => a.key === 'boilerCount')).toMatchObject({ value: 8, unit: 'boilers' });
    // Only the public sources are asked, and only with the site's public identifiers.
    expect(calls.every((u) => u.startsWith('https://api.weather.gov/') || u.startsWith('https://data.seattle.gov/'))).toBe(true);
  });

  it('honours hours', async () => {
    mockSources({ weather: true, energy: true });
    const { body } = await get('?buildingId=2200-westlake&hours=6');
    expect(body.inputs).toHaveLength(12 * 4 + 1);
    expect(body.inputs[0].t).toBe(body.nowMs - 6 * HOUR);
  });

  it('degrades to generated weather when the weather source is down', async () => {
    mockSources({ weather: false, energy: true });
    const { status, body } = await get('?buildingId=2200-westlake');
    expect(status).toBe(200);
    expect(body.inputs.every((p) => p.origin === 'generated')).toBe(true);
    expect(body.weather.status).toBe('generated');
    expect(body.weather.error).toBe('HTTP 503');
    expect(body.outputDetail).toBe('modelled from generated weather');
    expect(body.validation.status).toBe('ok');
  });

  it('still serves the model when the yearly report is down', async () => {
    mockSources({ weather: true, energy: false });
    const { status, body } = await get('?buildingId=2200-westlake');
    expect(status).toBe(200);
    expect(body.validation.status).toBe('unavailable');
    expect(body.outputs.length).toBeGreaterThan(0);
  });
});

/** The six starter simulations are the old what-if presets: same names, same effect, same findings. */
import { describe, expect, it } from 'vitest';
import { getBundledBuilding } from '@/lib/bundledBuildings';
import type { SourceResult, WeatherData } from '@/lib/realworld/types';
import { unpackSeries } from '@/lib/simulations/aggregate';
import { runSimulation } from '@/lib/simulations/run';
import { STARTER_SIMULATIONS } from '@/lib/simulations/starters';
import { SimulationConfigSchema } from '@/lib/simulations/types';
import { simulationIssues } from '@/lib/simulations/validate';
import { DEFAULT_WHATIF_HOURS, WHATIF_PRESETS, runWhatIf } from '@/lib/whatif';

const HOUR = 3_600_000;
const building = getBundledBuilding('2200-westlake')!;
/** Noon UTC on 30 December 2026 (4 am in Seattle) and 21 July 2026 (5 am), as in tests/whatif.test.ts. */
const WINTER = Date.UTC(2026, 11, 30, 12);
const SUMMER = Date.UTC(2026, 6, 21, 12);
/** Not on the model's 15-minute grid, and an afternoon: "tonight" starts hours from now. */
const OFF_GRID = Date.UTC(2026, 2, 11, 21, 31, 7);

function weatherAround(now: number, tempF = 40): SourceResult<WeatherData> {
  const history = Array.from({ length: 41 }, (_, i) => ({ time: new Date(now - (40 - i) * HOUR).toISOString(), tempF: tempF + Math.sin(i / 4) * 3 }));
  const forecast = Array.from({ length: 24 }, (_, i) => ({ time: new Date(now + i * HOUR).toISOString(), tempF: tempF + 1 + Math.sin(i / 4) * 3, precipPct: 20 }));
  return {
    status: 'ok', source: { name: 'test source', url: 'https://example.test', cadence: 'never' }, fetchedAt: new Date(now).toISOString(),
    data: { station: 'KBFI', observedAt: new Date(now).toISOString(), description: 'Cloudy', tempF, humidityPct: 80, windMph: 5, history, forecast, alerts: [] },
  };
}

describe('the starter simulations', () => {
  it('are the six presets, in their order, with their names and hints', () => {
    expect(STARTER_SIMULATIONS.map((s) => s.starterKey)).toEqual(WHATIF_PRESETS.map((p) => p.id));
    expect(STARTER_SIMULATIONS.map((s) => s.starterKey)).toEqual([
      'cold-snap-2-boilers', 'cold-snap-4-boilers', 'heat-wave-half-rejection', 'six-more-chargers', 'sold-out-weekend', 'lose-boiler-tonight',
    ]);
    for (const starter of STARTER_SIMULATIONS) {
      const preset = WHATIF_PRESETS.find((p) => p.id === starter.starterKey)!;
      expect(starter.name).toBe(preset.label);
      expect(starter.description).toBe(preset.hint);
      expect(starter.window).toEqual({ start: { kind: 'now' }, length: { value: DEFAULT_WHATIF_HOURS, unit: 'hours' } });
    }
  });

  it('are valid configurations for the building', () => {
    for (const starter of STARTER_SIMULATIONS) {
      expect(SimulationConfigSchema.safeParse({ window: starter.window, items: starter.items }).success, starter.starterKey).toBe(true);
      expect(simulationIssues(building, starter, WINTER), starter.starterKey).toEqual([]);
    }
  });

  const cases = STARTER_SIMULATIONS.flatMap((starter) => [
    [starter.starterKey, 'a winter night, generated weather', WINTER, null],
    [starter.starterKey, 'a summer morning, generated weather', SUMMER, null],
    [starter.starterKey, 'an afternoon off the grid, real weather', OFF_GRID, weatherAround(OFF_GRID)],
  ] as Array<[string, string, number, SourceResult<WeatherData> | null]>);

  it.each(cases)('%s gives what runWhatIf gives for the preset — %s', (key, _when, nowMs, weather) => {
    const starter = STARTER_SIMULATIONS.find((s) => s.starterKey === key)!;
    const preset = WHATIF_PRESETS.find((p) => p.id === key)!;
    const old = runWhatIf({ building, weather, nowMs, hours: DEFAULT_WHATIF_HOURS, changes: preset.changes(nowMs) });
    const now = runSimulation({ building, weather, nowMs, simulation: starter });

    expect(now.comparison).toEqual(old.comparison);
    expect(now.findings).toEqual(old.findings);
    // And the rest that can be compared one to one.
    expect(now.window).toMatchObject({ from: old.nowMs, to: old.nowMs + old.hours * HOUR, hours: old.hours });
    expect(now.weather.detail).toBe(old.weather.detail);
    expect(now.weather.points).toEqual(old.weather.points);
    expect(now.weather.scenarioChanged).toBe(old.inputs.weatherChanged);
    expect(now.plant).toEqual(old.plant);
    expect(now.structures).toEqual(old.structures);
    expect(now.assumptionsUsed).toEqual(old.assumptionsUsed);
    expect(now.resolution).toBe('15min');
    const rows = unpackSeries(now.series);
    expect(rows).toHaveLength(old.scenario.rows.length);
    rows.forEach((row, i) => {
      expect(row.t).toBe(old.scenario.rows[i].t);
      expect(row.scenario.loopSupplyF.mean).toBe(old.scenario.rows[i].loopSupplyF);
      expect(row.scenario.electricKw.mean).toBe(old.scenario.rows[i].electricKw);
      expect(row.scenario.boilersAvailableMin).toBe(old.scenario.rows[i].boilersAvailable);
      expect(row.baseline.gasThermsH.mean).toBe(old.baseline.rows[i].gasThermsH);
      expect(row.scenario.outdoorF.mean).toBe(old.scenario.rows[i].outdoorF);
    });
  });

  it('every starter changes something, and none of them adds a finding a what-if run would not have', () => {
    for (const starter of STARTER_SIMULATIONS) {
      const r = runSimulation({ building, weather: null, nowMs: WINTER, simulation: starter });
      expect(r.limits, starter.starterKey).toEqual([]);
      expect(r.equipment).toEqual([]);
      expect(r.utilities).toEqual([]);
      expect(r.sensors).toEqual([]);
      expect(r.items.every((i) => i.model === 'modelled')).toBe(true);
    }
  });
});

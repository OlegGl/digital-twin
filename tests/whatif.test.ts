/** "What if" on the building: runs against the baseline, findings, the dependency graph and the API (network mocked). */
import { readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';
import { getBundledBuilding } from '@/lib/bundledBuildings';
import { ASSUMPTIONS, buildInputs, buildPlant, simulate } from '@/lib/model';
import type { SourceResult, WeatherData } from '@/lib/realworld/types';
import {
  DEFAULT_WHATIF_HOURS, UnknownNodeError, WHATIF_ASSUMPTIONS, WHATIF_PRESETS, WhatIfChangesSchema, WhatIfInputError,
  buildDependencyGraph, dependentsOf, describeChanges, listEquipment, normaliseChanges, queryToRun, removeChange, runToQuery,
  runWhatIf, seattleClock, tonightWindow,
  type DependencyResult, type WhatIfChanges, type WhatIfResponse,
} from '@/lib/whatif';

const HOUR = 3_600_000;
const building = getBundledBuilding('2200-westlake')!;
const plant = buildPlant(building);
/** Noon UTC on 30 December 2026: 4 am in Seattle, a winter night. */
const NOW = Date.UTC(2026, 11, 30, 12);
/** 21 July 2026, 5 am in Seattle. */
const SUMMER = Date.UTC(2026, 6, 21, 12);
const SOURCE = { name: 'test source', url: 'https://example.test', cadence: 'never' };

function weatherAround(now: number, tempF = 40): SourceResult<WeatherData> {
  const history = Array.from({ length: 41 }, (_, i) => ({ time: new Date(now - (40 - i) * HOUR).toISOString(), tempF: tempF + Math.sin(i / 4) * 3 }));
  const forecast = Array.from({ length: 24 }, (_, i) => ({ time: new Date(now + i * HOUR).toISOString(), tempF: tempF + 1 + Math.sin(i / 4) * 3, precipPct: 20 }));
  return {
    status: 'ok', source: SOURCE, fetchedAt: new Date(now).toISOString(),
    data: { station: 'KBFI', observedAt: new Date(now).toISOString(), description: 'Cloudy', tempF, humidityPct: 80, windMph: 5, history, forecast, alerts: [] },
  };
}

/** A run on the generated climate (no weather source), so the figures do not depend on anything but the code. */
const run = (changes: WhatIfChanges = {}, nowMs = NOW, hours?: number): WhatIfResponse =>
  runWhatIf({ building, weather: null, nowMs, changes, ...(hours !== undefined ? { hours } : {}) });
const ids = (r: WhatIfResponse) => r.findings.map((f) => f.id);
const finding = (r: WhatIfResponse, id: string) => r.findings.find((f) => f.id === id);
const severities = (r: WhatIfResponse) => new Set(r.findings.map((f) => f.severity));

describe('the model accepts equipment that changes during a run', () => {
  const inputs = buildInputs({ fromMs: NOW - 12 * HOUR, toMs: NOW + 24 * HOUR, weather: null });

  it('gives the same run when `equipmentAt` changes nothing', () => {
    const plain = simulate(plant, inputs, { outdoorOffsetF: -15 });
    expect(simulate(plant, inputs, { outdoorOffsetF: -15, equipmentAt: () => undefined })).toEqual(plain);
    expect(simulate(plant, inputs, { outdoorOffsetF: -15, equipmentAt: () => ({}) })).toEqual(plain);
  });

  it('gives the run-wide result when every step is given the same equipment', () => {
    const wide = simulate(plant, inputs, { outdoorOffsetF: -20, boilersAvailable: 3, heatRejectionAvailable: 0.4, evChargers: 10 });
    const stepped = simulate(plant, inputs, {
      outdoorOffsetF: -20,
      equipmentAt: () => ({ boilersAvailable: 3, heatRejectionAvailable: 0.4, evChargers: 10 }),
    });
    expect(stepped.steps).toEqual(wide.steps);
    expect(stepped.finalLoopF).toBe(wide.finalLoopF);
  });

  it('applies an outage only to the steps it names', () => {
    const from = NOW + 2 * HOUR;
    const to = NOW + 8 * HOUR;
    const base = simulate(plant, inputs, { outdoorOffsetF: -20 });
    const outage = simulate(plant, inputs, {
      outdoorOffsetF: -20,
      equipmentAt: (p) => (p.t >= from && p.t < to ? { boilersAvailable: 0 } : undefined),
    });
    outage.steps.forEach((s, i) => {
      if (s.t < from) expect(s).toEqual(base.steps[i]);
      if (s.t >= from && s.t < to) expect(s.boilersFiring).toBe(0);
    });
    expect(Math.min(...outage.steps.map((s) => s.loopSupplyF))).toBeLessThan(ASSUMPTIONS.loopLowF.value - 5);
    // Back in service: the boilers bring the loop back to its setpoint.
    expect(outage.steps[outage.steps.length - 1].loopSupplyF).toBeCloseTo(ASSUMPTIONS.loopLowF.value, 6);
  });
});

describe('a run with no changes', () => {
  const r = run();

  it('is identical to the baseline and says there is no difference', () => {
    expect(r.comparison.identical).toBe(true);
    expect(r.scenario).toEqual(r.baseline);
    expect(r.inputs.scenario).toEqual(r.inputs.baseline);
    expect(r.changeList).toEqual([]);
    expect(ids(r)).toEqual(['no-change']);
    expect(r.findings[0]).toMatchObject({ severity: 'info' });
    expect(r.findings[0].title).toMatch(/No difference/);
    expect(r.comparison.delta).toMatchObject({ peakKw: 0, gasTherms: 0, electricityKwh: 0, hoursOutsideBand: 0, costUsd: 0 });
  });

  it('covers now to +48 h on the 15-minute grid, after the warm-up the model also uses', () => {
    expect(r.hours).toBe(DEFAULT_WHATIF_HOURS);
    expect(r.baseline.rows).toHaveLength(48 * 4 + 1);
    expect(r.baseline.rows[0].t).toBe(r.nowMs);
    expect(r.baseline.rows[r.baseline.rows.length - 1].t).toBe(r.nowMs + 48 * HOUR);
    // The baseline is the behaviour model's own run of the same hours.
    const inputs = buildInputs({ fromMs: NOW - 12 * HOUR, toMs: NOW + 48 * HOUR, weather: null });
    const model = simulate(plant, inputs).steps.filter((s) => s.t >= NOW);
    expect(r.baseline.rows.map((row) => row.loopSupplyF)).toEqual(model.map((s) => Math.round(s.loopSupplyF * 100) / 100));
    expect(r.baseline.rows.map((row) => row.electricKw)).toEqual(model.map((s) => Math.round(s.electricKw * 10) / 10));
  });

  it('treats changes that change nothing as no changes', () => {
    const noop = run({ boilersOut: 0, heatRejectionPct: 100, outdoorOffsetF: 0, extraEvChargers: 0, occupancyPct: { hotel: 100 }, window: { startHours: 2, durationHours: 4 } });
    expect(noop.changes).toEqual({});
    expect(ids(noop)).toEqual(['no-change']);
  });

  it('is deterministic', () => {
    expect(run()).toEqual(r);
    const changes: WhatIfChanges = { weather: 'cold-snap', boilersOut: 4, extraEvChargers: 3, occupancyPct: { hotel: 120 } };
    expect(run(changes)).toEqual(run(changes));
  });
});

describe('boilers out of service', () => {
  it('on a cold snap with half the boilers: the loop falls, heating goes unmet, and the finding names who is affected', () => {
    const r = run({ weather: 'cold-snap', boilersOut: 4 });
    const { baseline, scenario } = r.comparison;
    expect(Math.min(...r.inputs.scenario.map((p) => p.outdoorF))).toBeCloseTo(WHATIF_ASSUMPTIONS.coldSnapLowF.value, 0);
    expect(scenario.loopMinF).toBeLessThan(baseline.loopMinF - 10);
    expect(scenario.loopMinF).toBeCloseTo(ASSUMPTIONS.loopTripLowF.value, 3);
    expect(scenario.hoursBelowBand).toBeGreaterThan(10);
    expect(scenario.unmetHeating.peakKbtuH).toBeGreaterThan(1000);
    expect(baseline.unmetHeating.hours).toBe(0);
    expect(scenario.boilersSpareMin).toBeLessThan(0);

    const problem = finding(r, 'unmet-heating')!;
    expect(problem.severity).toBe('problem');
    expect(r.findings[0]).toBe(problem); // worst first
    expect(problem.structureIds).toEqual(expect.arrayContaining(['aria', 'arte', 'azur', 'wfm', 'rtl']));
    expect(problem.structureIds).not.toContain('gar'); // the garage is not heated
    for (const name of ['Aria Tower', 'Arte Tower', 'Azur Tower']) expect(problem.detail).toContain(name);
    expect(problem.detail).toMatch(/Estimate: rooms would cool by up to about [\d.]+ °F per hour/);
    expect(finding(r, 'boilers')).toMatchObject({ severity: 'problem' });
    expect(ids(r)).not.toContain('rides-through');
  });

  it('shares the largest shortfall among the structures and estimates the drift from it', () => {
    const r = run({ weather: 'cold-snap', boilersOut: 4 });
    const heating = r.comparison.affected.filter((a) => a.mode === 'heating');
    expect(heating.reduce((sum, a) => sum + a.shortfallKbtuH, 0)).toBeCloseTo(r.comparison.scenario.unmetHeating.peakKbtuH, 3);
    const aria = heating.find((a) => a.id === 'aria')!;
    const uses = plant.structures.find((s) => s.id === 'aria')!.uses;
    const stored = uses.reduce((sum, u) => sum + (u.areaSqFt * WHATIF_ASSUMPTIONS.indoorMassBtuPerSqFtF.value) / 1000, 0);
    const lost = uses.reduce((sum, u) => sum + (u.areaSqFt * (u.kind === 'hotel' ? ASSUMPTIONS.uaHotel.value : ASSUMPTIONS.uaResidential.value)) / 1000, 0);
    expect(aria.driftFPerHour).toBeCloseTo(aria.shortfallKbtuH / stored, 9);
    expect(aria.settleF).toBeCloseTo(aria.shortfallKbtuH / lost, 9);
    expect(aria.driftFPerHour).toBeGreaterThan(0.1);
    expect(aria.driftFPerHour).toBeLessThan(3);
  });

  it('on a cold snap with two out: every boiler left is needed — a watch, not a problem', () => {
    const r = run({ weather: 'cold-snap', boilersOut: 2 });
    expect(r.comparison.scenario.unmetHeating.hours).toBe(0);
    expect(r.comparison.scenario.boilersNeededPeak).toBe(6);
    expect(r.comparison.scenario.boilersSpareMin).toBe(0);
    expect(finding(r, 'boilers')).toMatchObject({ severity: 'watch', title: 'No spare boiler' });
    expect(severities(r).has('problem')).toBe(false);
    // Colder weather: more gas and more electricity than the baseline.
    expect(r.comparison.delta.gasTherms).toBeGreaterThan(500);
    expect(r.comparison.delta.peakKw).toBeGreaterThan(50);
  });

  it('in mild weather: the plant rides through', () => {
    const r = run({ boilersOut: 3 });
    expect(r.comparison.scenario.unmetHeating.hours).toBe(0);
    expect(r.comparison.scenario.hoursOutsideBand).toBe(0);
    expect(r.comparison.scenario.boilersAvailableMin).toBe(5);
    expect(r.comparison.scenario.boilersSpareMin).toBeGreaterThanOrEqual(1);
    const bottomLine = finding(r, 'rides-through')!;
    expect(bottomLine.detail).toMatch(/^The plant rides through this/);
    expect([...severities(r)]).toEqual(['info']);
    expect(finding(r, 'boilers')!.detail).toMatch(/N\+1 margin holds/);
  });

  it('only inside the outage window, when one is given', () => {
    const r = run({ boilersOut: 8, window: { startHours: 4, durationHours: 6 } });
    expect(r.outage).toEqual({ from: r.nowMs + 4 * HOUR, to: r.nowMs + 10 * HOUR });
    for (const row of r.scenario.rows) {
      const inside = row.t >= r.outage!.from && row.t < r.outage!.to;
      expect(row.boilersAvailable).toBe(inside ? 0 : 8);
      if (inside) expect(row.boilersFiring).toBe(0);
    }
    // Identical to the baseline until the outage starts; the loop sags during it and recovers after.
    const startIndex = r.scenario.rows.findIndex((row) => row.t === r.outage!.from);
    expect(startIndex).toBe(16);
    expect(r.scenario.rows.slice(0, startIndex)).toEqual(r.baseline.rows.slice(0, startIndex));
    expect(r.comparison.scenario.loopMinF).toBeLessThan(60);
    expect(r.scenario.rows[r.scenario.rows.length - 1].loopSupplyF).toBeCloseTo(ASSUMPTIONS.loopLowF.value, 1);
    expect(describeChanges(r.changes).map((c) => c.label)).toEqual(['8 boilers out', 'Outage starts in 4 h, lasts 6 h']);
  });

  it('refuses more boilers than the block has', () => {
    expect(() => run({ boilersOut: 9 })).toThrow(WhatIfInputError);
  });
});

describe('a heat wave with reduced heat rejection', () => {
  const r = run({ weather: 'heat-wave', heatRejectionPct: 50 }, SUMMER);

  it('drives the loop above its band and leaves cooling unmet', () => {
    const { baseline, scenario } = r.comparison;
    expect(Math.max(...r.inputs.scenario.map((p) => p.outdoorF))).toBeCloseTo(WHATIF_ASSUMPTIONS.heatWaveHighF.value, 0);
    expect(scenario.loopMaxF).toBeCloseTo(ASSUMPTIONS.loopTripHighF.value, 3);
    expect(scenario.hoursAboveBand).toBeGreaterThan(baseline.hoursAboveBand + 5);
    expect(scenario.unmetCooling.peakKbtuH).toBeGreaterThan(1000);
    expect(scenario.heatRejectionCapacityMinKbtuH).toBeCloseTo(plant.heatRejectionKbtuH / 2, 6);
    expect(finding(r, 'unmet-cooling')).toMatchObject({ severity: 'problem' });
    expect(finding(r, 'unmet-cooling')!.detail).toMatch(/rooms would warm/);
    expect(finding(r, 'heat-rejection')).toMatchObject({ severity: 'problem' });
    expect(r.findings[0].severity).toBe('problem');
  });

  it('leaves less unmet with all of the heat rejection in service', () => {
    const full = run({ weather: 'heat-wave' }, SUMMER);
    expect(full.comparison.scenario.unmetCooling.totalKbtu).toBeLessThan(r.comparison.scenario.unmetCooling.totalKbtu / 2);
  });

  it('marks the changed weather as generated and eases it in from the present', () => {
    const real = runWhatIf({ building, weather: weatherAround(NOW), nowMs: NOW, changes: { weather: 'cold-snap' } });
    expect(real.inputs.baseline[0].origin).toBe('real');
    expect(real.inputs.baseline.some((p) => p.origin === 'forecast')).toBe(true);
    // At "now" nothing has changed yet, so the point is still the real one.
    expect(real.inputs.scenario[0]).toEqual(real.inputs.baseline[0]);
    expect(real.inputs.scenario.slice(1).every((p) => p.origin === 'generated')).toBe(true);
    expect(real.inputs.weatherChanged).toBe(true);
    expect(real.inputs.scenarioDetail).toMatch(/generated: a cold snap design day/);
    expect(real.weather.status).toBe('mixed');
    // After the ramp the scenario follows the design day: lowest about 3 am, highest about 3 pm.
    const after = real.inputs.scenario.filter((p) => p.t >= NOW + WHATIF_ASSUMPTIONS.weatherRampHours.value * HOUR);
    expect(Math.min(...after.map((p) => p.outdoorF))).toBeCloseTo(20, 0);
    expect(Math.max(...after.map((p) => p.outdoorF))).toBeCloseTo(32, 0);
    const coldest = after.reduce((a, b) => (b.outdoorF < a.outdoorF ? b : a));
    expect(seattleClock(coldest.t)).toMatch(/ (2:45|3|3:15) am$/);
  });

  it('shifts the outdoor temperature by an offset', () => {
    const shifted = run({ outdoorOffsetF: -10 });
    const last = shifted.inputs.scenario.length - 1;
    expect(shifted.inputs.scenario[last].outdoorF).toBeCloseTo(shifted.inputs.baseline[last].outdoorF - 10, 1);
    expect(shifted.comparison.delta.gasTherms).toBeGreaterThan(0);
  });
});

describe('more EV chargers', () => {
  const r = run({ extraEvChargers: 6 });

  it('raises the garage and the block by the chargers’ draw, step by step', () => {
    const perCharger = ASSUMPTIONS.evChargerKw.value * ASSUMPTIONS.evBusyShare.value;
    r.scenario.rows.forEach((row, i) => {
      const expected = 6 * perCharger * r.inputs.baseline[i].occupancy.garage;
      expect(row.structureKw.gar - r.baseline.rows[i].structureKw.gar).toBeCloseTo(expected, 0);
      expect(row.electricKw - r.baseline.rows[i].electricKw).toBeCloseTo(expected, 0);
    });
  });

  it('raises the peaks by the expected amount and nothing else', () => {
    const busiest = Math.max(...r.inputs.baseline.map((p) => p.occupancy.garage));
    const expected = 6 * ASSUMPTIONS.evChargerKw.value * ASSUMPTIONS.evBusyShare.value * busiest;
    expect(expected).toBeCloseTo(90, 0);
    expect(r.comparison.delta.peakKwByStructure.gar).toBeCloseTo(expected, 0);
    expect(r.comparison.delta.peakKw).toBeGreaterThan(0.5 * expected);
    expect(r.comparison.delta.peakKw).toBeLessThanOrEqual(expected + 0.5);
    for (const id of ['aria', 'arte', 'azur', 'wfm', 'rtl']) expect(r.comparison.delta.peakKwByStructure[id]).toBe(0);
    expect(r.comparison.delta.gasTherms).toBeCloseTo(0, 6);
    expect(r.comparison.scenario.loopMinF).toBe(r.comparison.baseline.loopMinF);
    expect(finding(r, 'electric-peak')!.detail).toContain('Parking Garage +90 kW');
    expect(finding(r, 'electric-peak')!.detail).toMatch(/assumed 2,400 kW service \(estimate\)/);
    expect(ids(r)[0]).toBe('rides-through');
  });

  it('prices the difference with the assumed tariff and says it is an estimate', () => {
    expect(r.comparison.delta.costUsd).toBeCloseTo(r.comparison.delta.electricityKwh * WHATIF_ASSUMPTIONS.electricityUsdPerKwh.value, 6);
    expect(finding(r, 'energy')!.detail).toMatch(/assumed prices .*estimate/);
  });
});

describe('use of the space', () => {
  it('scales the schedule of the uses named and leaves the others alone', () => {
    const r = run({ occupancyPct: { hotel: 130, shops: 120 } });
    r.inputs.scenario.forEach((p, i) => {
      const base = r.inputs.baseline[i].occupancy;
      expect(p.occupancy.hotel).toBeCloseTo(Math.min(1.5, base.hotel * 1.3), 2);
      expect(p.occupancy.grocery).toBeCloseTo(Math.min(1.5, base.grocery * 1.2), 2);
      expect(p.occupancy.retail).toBeCloseTo(Math.min(1.5, base.retail * 1.2), 2);
      expect(p.occupancy.residential).toBe(base.residential);
      expect(p.occupancy.garage).toBe(base.garage);
      expect(p.origin).toBe(r.inputs.baseline[i].origin); // weather untouched
    });
    // A fuller hotel and busier shops draw more power; the towers of homes do not change.
    expect(r.comparison.delta.peakKwByStructure.aria).toBeGreaterThan(5);
    expect(r.comparison.delta.peakKwByStructure.wfm).toBeGreaterThan(5);
    expect(r.comparison.delta.electricityKwh).toBeGreaterThan(500);
    expect(r.comparison.identical).toBe(false);
  });

  it('works the other way for an emptier building', () => {
    const r = run({ occupancyPct: { hotel: 50, homes: 50, shops: 50 } });
    expect(r.comparison.delta.electricityKwh).toBeLessThan(-1000);
    // Less heat from people and equipment: the heat pumps and boilers make up for it.
    expect(r.comparison.scenario.boilersNeededPeak).toBeGreaterThanOrEqual(r.comparison.baseline.boilersNeededPeak);
  });
});

describe('what a response carries', () => {
  const r = run({ weather: 'cold-snap', boilersOut: 2 });

  it('labels every output as modelled and lists the assumptions, the what-if’s own included', () => {
    expect(r.outputDetail).toBe('modelled — what-if scenario, not a measurement');
    const keys = r.assumptionsUsed.map((a) => a.key);
    for (const key of ['serviceCapacityKw', 'electricityUsdPerKwh', 'gasUsdPerTherm', 'indoorMassBtuPerSqFtF', 'coldSnapLowF', 'boilerCount', 'loopTripLowF']) {
      expect(keys).toContain(key);
    }
    expect(new Set(keys).size).toBe(keys.length);
    expect(r.assumptionsUsed.find((a) => a.key === 'serviceCapacityKw')).toMatchObject({ group: 'What-if', basisLabel: 'engineering estimate' });
  });

  it('says so when the weather is generated', () => {
    expect(r.weather.status).toBe('generated');
    expect(r.inputs.baseline.every((p) => p.origin === 'generated')).toBe(true);
    const down = runWhatIf({ building, weather: { status: 'unavailable', source: SOURCE, error: 'HTTP 503' }, nowMs: NOW });
    expect(down.weather).toMatchObject({ status: 'generated', error: 'HTTP 503' });
    expect(down.weather.detail).toMatch(/weather source is not answering/);
  });

  it('honours the horizon and refuses an impossible one', () => {
    expect(run({}, NOW, 6).baseline.rows).toHaveLength(6 * 4 + 1);
    expect(() => run({}, NOW, 0)).toThrow(WhatIfInputError);
    expect(() => run({}, NOW, 1.5)).toThrow(WhatIfInputError);
  });
});

describe('changes: names, URL and presets', () => {
  it('round-trips a run through its query string', () => {
    const changes: WhatIfChanges = {
      weather: 'heat-wave', outdoorOffsetF: -5, boilersOut: 2, heatRejectionPct: 50, extraEvChargers: 6,
      occupancyPct: { hotel: 130, shops: 120 }, window: { startHours: 3, durationHours: 12 }, equipmentOut: { nodeId: 'w22-hvac-ct', units: 1 },
    };
    const query = runToQuery({ changes, hours: 72 });
    expect(queryToRun(new URLSearchParams(query))).toEqual({ changes, hours: 72 });
    expect(runToQuery({ changes: {}, hours: DEFAULT_WHATIF_HOURS })).toBe('');
  });

  it('drops what a query string gets wrong and keeps the rest', () => {
    const parsed = queryToRun(new URLSearchParams('wx=blizzard&b=2&hr=abc&ev=-4&hotel=130&h=9999&node=w22-hvac-ct'));
    expect(parsed).toEqual({ changes: { boilersOut: 2, occupancyPct: { hotel: 130 }, equipmentOut: { nodeId: 'w22-hvac-ct' } }, hours: DEFAULT_WHATIF_HOURS });
  });

  it('names each change and removes one at a time', () => {
    const changes: WhatIfChanges = { weather: 'cold-snap', boilersOut: 1, occupancyPct: { hotel: 130, homes: 90 } };
    expect(describeChanges(changes).map((c) => c.label)).toEqual(['Cold snap: 20–32 °F', '1 boiler out', 'Hotel use 130 %', 'Use of the homes 90 %']);
    expect(removeChange(changes, 'occupancy-hotel')).toEqual({ weather: 'cold-snap', boilersOut: 1, occupancyPct: { homes: 90 } });
    expect(removeChange(removeChange(changes, 'occupancy-hotel'), 'occupancy-homes')).toEqual({ weather: 'cold-snap', boilersOut: 1 });
    // Without an outage there is nothing for a window to apply to.
    expect(removeChange({ boilersOut: 1, window: { startHours: 0, durationHours: 6 } }, 'boilersOut')).toEqual({});
    expect(normaliseChanges({ boilersOut: 0, heatRejectionPct: 100 })).toEqual({});
  });

  it('ships presets that are valid and do what their names say', () => {
    const byId = Object.fromEntries(WHATIF_PRESETS.map((p) => [p.id, run(WhatIfChangesSchema.parse(p.changes(NOW)))]));
    expect(Object.keys(byId)).toEqual([
      'cold-snap-2-boilers', 'cold-snap-4-boilers', 'heat-wave-half-rejection', 'six-more-chargers', 'sold-out-weekend', 'lose-boiler-tonight',
    ]);
    expect(finding(byId['cold-snap-2-boilers'], 'boilers')!.severity).toBe('watch');
    expect(finding(byId['cold-snap-4-boilers'], 'unmet-heating')!.severity).toBe('problem');
    expect(finding(byId['heat-wave-half-rejection'], 'unmet-cooling')!.severity).toBe('problem');
    expect(byId['six-more-chargers'].comparison.delta.peakKwByStructure.gar).toBeCloseTo(90, 0);
    expect(byId['sold-out-weekend'].comparison.delta.electricityKwh).toBeGreaterThan(0);
    expect(ids(byId['lose-boiler-tonight'])).toContain('rides-through');
    expect(byId['lose-boiler-tonight'].comparison.scenario.boilersAvailableMin).toBe(7);
  });

  it('places "tonight" from 8 pm to 8 am Seattle time', () => {
    expect(tonightWindow(Date.UTC(2026, 11, 30, 20))).toEqual({ startHours: 8, durationHours: 12 }); // noon
    expect(tonightWindow(Date.UTC(2026, 11, 31, 6))).toEqual({ startHours: 0, durationHours: 10 }); // 10 pm
    expect(tonightWindow(Date.UTC(2026, 11, 30, 11))).toEqual({ startHours: 0, durationHours: 5 }); // 3 am
  });
});

describe('dependency graph', () => {
  const graph = buildDependencyGraph(building);

  it('is built from every node and pipe of the configuration, source → load', () => {
    expect(graph.nodes.size).toBe(building.systems.reduce((n, s) => n + s.nodes.length, 0));
    const pipes = building.systems.reduce((n, s) => n + s.pipes.length, 0);
    expect([...graph.feeds.values()].reduce((n, e) => n + e.length, 0)).toBe(pipes);
    expect([...graph.fedBy.values()].reduce((n, e) => n + e.length, 0)).toBe(pipes);
    expect(graph.feeds.get('w22-elec-src')!.map((e) => e.to)).toEqual(['w22-elec-swgr']);
  });

  it('a boiler pair: what the drawing shows downstream, shared redundancy, and the model run it stands for', () => {
    const dep = dependentsOf(building, 'w22-hvac-arte-blr');
    expect(dep.basis).toBe('per the twin’s drawing');
    expect(dep.node).toMatchObject({ name: 'Arte Roof Boilers B-3/4', structureId: 'arte', units: { count: 2, unitName: 'boiler', tags: ['B-3', 'B-4'] } });
    expect(dep.dependents.map((d) => d.id)).toEqual(['w22-hvac-arte-mid', 'w22-hvac-arte-l1']);
    // The corridor riser is also drawn fed by the make-up air unit.
    expect(dep.dependents[0]).toMatchObject({ dependency: 'other-feed', depth: 1 });
    expect(dep.dependents[0].otherFeeds[0]).toMatch(/Arte Make-Up Air Unit/);
    expect(dep.redundancy.kind).toBe('shared');
    expect(dep.redundancy.note).toMatch(/all 8 boilers heating one condenser loop.*other 6 carry the load/);
    expect(dep.model).toMatchObject({ kind: 'boilers', boilersOut: 2, unitsTotal: 2 });
    expect(dep.structures).toEqual([{ id: 'arte', name: 'Arte Tower' }]);
    expect(dep.sensors.length).toBeGreaterThan(0);
    expect(dep.sensors.every((s) => s.floorId === 'w22-f216')).toBe(true);
    expect(dep.limits.join(' ')).toMatch(/demo-level sketch/);
    // One boiler of the pair.
    expect(dependentsOf(building, 'w22-hvac-arte-blr', 1).model).toMatchObject({ boilersOut: 1, unitsOut: 1 });
  });

  it('"what if B-3 fails" lists the dependents and runs the model with one boiler fewer', () => {
    const r = run({ equipmentOut: { nodeId: 'w22-hvac-arte-blr', units: 1 } });
    expect(r.dependencies!.node.id).toBe('w22-hvac-arte-blr');
    expect(r.comparison.scenario.boilersAvailableMin).toBe(7);
    expect(r.changeList.map((c) => c.label)).toEqual(['Out of service: Arte Roof Boilers B-3/4 (1 unit)']);
    expect(finding(r, 'dependents')!.detail).toMatch(/^Per the twin’s drawing\./);
    expect(ids(r)).toContain('rides-through');
    // The whole pair, on a cold snap with two more out: four left, and heating falls short.
    const hard = run({ weather: 'cold-snap', boilersOut: 2, equipmentOut: { nodeId: 'w22-hvac-arte-blr' } });
    expect(hard.comparison.scenario.boilersAvailableMin).toBe(4);
    expect(finding(hard, 'unmet-heating')).toBeDefined();
    expect(() => run({ equipmentOut: { nodeId: 'w22-hvac-arte-blr', units: 3 } })).toThrow(WhatIfInputError);
  });

  it('a single-feed panel: hard dependents, and the chargers that hang on it', () => {
    const dep = dependentsOf(building, 'w22-elec-gar');
    expect(dep.dependents).toHaveLength(1);
    expect(dep.dependents[0]).toMatchObject({ id: 'w22-elec-ev', dependency: 'hard', otherFeeds: [], structureId: 'gar' });
    expect(dep.redundancy.kind).toBe('single-feed');
    expect(dep.redundancy.note).toMatch(/^Hard dependency: 1 item downstream has no other feed drawn \(EV Charging Distribution\)/);
    expect(dep.model).toBeNull();
    expect(dep.fedBy.map((f) => f.id)).toEqual(['w22-elec-swgr']);
  });

  it('the main switchgear: everything behind it is a hard dependent except what the generator also feeds', () => {
    const dep = dependentsOf(building, 'w22-elec-swgr');
    expect(dep.dependents).toHaveLength(22);
    const other = dep.dependents.filter((d) => d.dependency === 'other-feed');
    expect(other.map((d) => d.id)).toEqual(['w22-elec-htl-ats']);
    expect(other[0].otherFeeds).toEqual(['Emergency Generator (emergency feeder)']);
    expect(dep.hardCount).toBe(21);
    expect(dep.structures.map((s) => s.id).sort()).toEqual(['aria', 'arte', 'azur', 'gar', 'rtl', 'wfm']);
    expect(dep.sensors.every((s) => building.floors.some((f) => f.id === s.floorId && f.sensors.some((x) => x.id === s.id && x.type === 'ELECTRICAL')))).toBe(true);
    // No counterpart in the model: the run is the baseline, and the finding says so.
    const r = run({ equipmentOut: { nodeId: 'w22-elec-swgr' } });
    expect(r.comparison.identical).toBe(true);
    expect(finding(r, 'dependents')).toMatchObject({ severity: 'watch' });
    expect(finding(r, 'no-model-run')).toBeDefined();
  });

  it('heat rejection and chargers map to the model too', () => {
    expect(dependentsOf(building, 'w22-hvac-ct', 1).model).toMatchObject({ kind: 'heat-rejection', heatRejectionLostShare: 0.5 });
    expect(dependentsOf(building, 'w22-hvac-ct').model).toMatchObject({ heatRejectionLostShare: 1 });
    const ct = run({ weather: 'heat-wave', equipmentOut: { nodeId: 'w22-hvac-ct', units: 1 } }, SUMMER);
    expect(ct.comparison.scenario.heatRejectionCapacityMinKbtuH).toBeCloseTo(plant.heatRejectionKbtuH / 2, 6);
    const ev = run({ equipmentOut: { nodeId: 'w22-elec-ev' } });
    expect(ev.dependencies!.model).toMatchObject({ kind: 'ev-chargers', chargersOut: 6 });
    expect(ev.comparison.delta.peakKwByStructure.gar).toBeCloseTo(-90, 0);
    expect(ev.dependencies!.redundancy.kind).toBe('none-downstream');
  });

  it('answers for every node of the building, and refuses one it does not have', () => {
    const all = listEquipment(building).flatMap((g) => g.nodes);
    expect(all).toHaveLength(78);
    expect(all.filter((n) => n.modelKind === 'boilers').reduce((n, e) => n + e.units!.count, 0)).toBe(ASSUMPTIONS.boilerCount.value);
    for (const node of all) {
      const dep: DependencyResult = dependentsOf(building, node.id);
      expect(dep.hardCount).toBe(dep.dependents.filter((d) => d.dependency === 'hard').length);
      expect(dep.dependents.some((d) => d.id === node.id)).toBe(false);
    }
    expect(() => dependentsOf(building, 'no-such-node')).toThrow(UnknownNodeError);
    expect(() => run({ equipmentOut: { nodeId: 'no-such-node' } })).toThrow(UnknownNodeError);
  });
});

describe('a what-if is a calculation and nothing else', () => {
  it('does not reach the database, the alerts, the simulator or the predictor', () => {
    const root = path.resolve(__dirname, '..', 'src');
    const files = [
      ...readdirSync(path.join(root, 'lib', 'whatif')).map((f) => path.join(root, 'lib', 'whatif', f)),
      path.join(root, 'app', 'api', 'whatif', 'route.ts'),
      path.join(root, 'app', 'api', 'whatif', 'dependencies', 'route.ts'),
    ];
    expect(files.length).toBeGreaterThan(8);
    for (const file of files) {
      const source = readFileSync(file, 'utf8');
      const imports = [...source.matchAll(/from '([^']+)'/g)].map((m) => m[1]);
      for (const target of imports) {
        expect(target, `${path.basename(file)} imports ${target}`).not.toMatch(/\/(db|dbQueries|monitoring|predict)(\/|$)|next\/headers/);
      }
      expect(source).not.toMatch(/cookies\(|localStorage|sessionStorage/);
    }
  });
});

describe('POST /api/whatif and GET /api/whatif/dependencies', () => {
  // The source fetchers cache per site in module state: a fresh module graph per test keeps them apart.
  beforeEach(() => vi.resetModules());
  afterEach(() => vi.unstubAllGlobals());

  function mockSources(opts: { weather: boolean }) {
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
      throw new Error(`unexpected request: ${url}`);
    }));
    return calls;
  }

  async function post(body: unknown): Promise<{ status: number; body: WhatIfResponse & { error?: string; issues?: unknown[] }; headers: Headers }> {
    const { POST } = await import('@/app/api/whatif/route');
    const res = await POST(new NextRequest('http://localhost/api/whatif', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: typeof body === 'string' ? body : JSON.stringify(body),
    }));
    return { status: res.status, body: await res.json(), headers: res.headers };
  }

  async function getDependencies(query: string) {
    const { GET } = await import('@/app/api/whatif/dependencies/route');
    const res = await GET(new NextRequest(`http://localhost/api/whatif/dependencies${query}`));
    return { status: res.status, body: await res.json() };
  }

  it.each([
    ['not JSON', '{nope'],
    ['no building', { changes: {} }],
    ['an unknown key', { buildingId: '2200-westlake', surprise: 1 }],
    ['an unknown change', { buildingId: '2200-westlake', changes: { earthquakes: 2 } }],
    ['an unknown design condition', { buildingId: '2200-westlake', changes: { weather: 'blizzard' } }],
    ['a negative boiler count', { buildingId: '2200-westlake', changes: { boilersOut: -1 } }],
    ['more boilers than the block has', { buildingId: '2200-westlake', changes: { boilersOut: 9 } }],
    ['heat rejection over 100 %', { buildingId: '2200-westlake', changes: { heatRejectionPct: 140 } }],
    ['a fractional horizon', { buildingId: '2200-westlake', hours: 1.5 }],
    ['a horizon that is too long', { buildingId: '2200-westlake', hours: 169 }],
    ['equipment the building does not have', { buildingId: '2200-westlake', changes: { equipmentOut: { nodeId: 'no-such-node' } } }],
  ])('answers 400 for %s', async (_name, body) => {
    mockSources({ weather: true });
    const res = await post(body);
    expect(res.status).toBe(400);
    expect(res.body.error).toBeTruthy();
  });

  it('answers 404 for a building without a model, without asking any source', async () => {
    const calls = mockSources({ weather: true });
    const res = await post({ buildingId: 'some-other-building', changes: { boilersOut: 1 } });
    expect(res.status).toBe(404);
    expect(res.body.error).toMatch(/No behaviour model/);
    expect(calls).toHaveLength(0);
  });

  it('serves both runs, the comparison, the findings, inputs with origins and the assumptions', async () => {
    const calls = mockSources({ weather: true });
    const { status, body, headers } = await post({ buildingId: '2200-westlake', changes: { weather: 'cold-snap', boilersOut: 4 } });
    expect(status).toBe(200);
    expect(body.buildingId).toBe('2200-westlake');
    expect(body.hours).toBe(48);
    expect(body.baseline.rows).toHaveLength(48 * 4 + 1);
    expect(body.scenario.rows).toHaveLength(body.baseline.rows.length);
    expect(body.inputs.baseline[0].origin).toBe('real');
    expect(body.inputs.baseline.some((p) => p.origin === 'forecast')).toBe(true);
    expect(body.inputs.scenario.slice(1).every((p) => p.origin === 'generated')).toBe(true);
    expect(body.weather.status).toBe('mixed');
    expect(body.weather.source?.name).toMatch(/National Weather Service/);
    expect(body.findings[0]).toMatchObject({ id: 'unmet-heating', severity: 'problem' });
    expect(body.comparison.scenario.unmetHeating.hours).toBeGreaterThan(0);
    expect(body.assumptionsUsed.length).toBeGreaterThan(40);
    expect(body.dependencies).toBeNull();
    // Only the public weather source is asked; nothing is stored and no cookie is set.
    expect(calls.length).toBeGreaterThan(0);
    expect(calls.every((u) => u.startsWith('https://api.weather.gov/'))).toBe(true);
    expect(headers.get('set-cookie')).toBeNull();
    expect(headers.get('cache-control')).toBe('no-store');
  });

  it('runs the baseline alone when no changes are sent, and honours hours', async () => {
    mockSources({ weather: true });
    const { status, body } = await post({ buildingId: '2200-westlake', hours: 12 });
    expect(status).toBe(200);
    expect(body.baseline.rows).toHaveLength(12 * 4 + 1);
    expect(body.comparison.identical).toBe(true);
    expect(body.findings.map((f) => f.id)).toEqual(['no-change']);
  });

  it('falls back to generated weather when the source is down, and says so', async () => {
    mockSources({ weather: false });
    const { status, body } = await post({ buildingId: '2200-westlake', changes: { extraEvChargers: 6 } });
    expect(status).toBe(200);
    expect(body.inputs.baseline.every((p) => p.origin === 'generated')).toBe(true);
    expect(body.weather.status).toBe('generated');
    expect(body.weather.error).toBe('HTTP 503');
    expect(body.weather.detail).toMatch(/not answering.*generated/);
    expect(body.findings.length).toBeGreaterThan(0);
  });

  it('includes the dependents when equipment is taken out', async () => {
    mockSources({ weather: true });
    const { status, body } = await post({ buildingId: '2200-westlake', changes: { equipmentOut: { nodeId: 'w22-hvac-gar-blr' } } });
    expect(status).toBe(200);
    expect(body.dependencies).toMatchObject({ basis: 'per the twin’s drawing', node: { id: 'w22-hvac-gar-blr' }, model: { boilersOut: 2 } });
    expect(body.comparison.scenario.boilersAvailableMin).toBe(6);
  });

  it('answers the graph query on its own', async () => {
    const calls = mockSources({ weather: true });
    expect((await getDependencies('')).status).toBe(400);
    expect((await getDependencies('?buildingId=some-other-building')).status).toBe(404);
    expect((await getDependencies('?buildingId=2200-westlake&nodeId=no-such-node')).status).toBe(404);
    expect((await getDependencies('?buildingId=2200-westlake&nodeId=w22-hvac-ct&units=0')).status).toBe(400);
    const list = await getDependencies('?buildingId=2200-westlake');
    expect(list.status).toBe(200);
    expect(list.body.equipment.map((g: { systemType: string }) => g.systemType)).toEqual(['ELECTRICAL', 'HVAC', 'WATER', 'GAS']);
    const dep = await getDependencies('?buildingId=2200-westlake&nodeId=w22-elec-gar');
    expect(dep.status).toBe(200);
    expect(dep.body).toMatchObject({ hardCount: 1, redundancy: { kind: 'single-feed' } });
    expect(calls).toHaveLength(0); // the graph needs no outside source
  });
});

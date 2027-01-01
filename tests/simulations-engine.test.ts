/** A run of a simulation: items of every kind, how they combine, the window, and the rows that are kept. */
import { describe, expect, it } from 'vitest';
import { ASSUMPTIONS, buildInputs, buildPlant, simulate } from '@/lib/model';
import type { SourceResult, WeatherData } from '@/lib/realworld/types';
import { aggregateSeries, packSeries, unpackSeries } from '@/lib/simulations/aggregate';
import { toWhatIfResponse } from '@/lib/simulations/chart';
import { runSimulation } from '@/lib/simulations/run';
import { SimulationInputError, type SimulationWindow } from '@/lib/simulations/types';
import { itemSpan, lengthInWords, resolutionFor, resolveWindow, seattleDateClock, whenLabel, windowLabel } from '@/lib/simulations/window';
import { runWhatIf } from '@/lib/whatif';
import {
  BOILERS_ARIA, BOILERS_ARTE, COOLING_TOWERS, DAY, EV_FEEDER, FREEZER, FROM_NOW_48H, GATE_READER, GENERATOR, HOUR, PANEL, PRODUCE, SPRINKLER,
  SUMMER, WINTER, building, finding, findingIds, range, rowAt, rowsOf, run,
} from './simulations-helpers';

const plant = buildPlant(building);
const sum = (values: number[]) => values.reduce((a, b) => a + b, 0);

describe('the model can lose a supply or move a setpoint for single steps', () => {
  const inputs = buildInputs({ fromMs: WINTER - 12 * HOUR, toMs: WINTER + 24 * HOUR, weather: null });
  const from = WINTER + 2 * HOUR;
  const to = WINTER + 8 * HOUR;
  const inside = (t: number) => t >= from && t < to;
  const base = simulate(plant, inputs);

  it('changes nothing when every supply is there and no setpoint is moved', () => {
    expect(simulate(plant, inputs, { equipmentAt: () => ({ gasAvailable: true, electricityAvailable: true }) })).toEqual(base);
    expect(simulate(plant, inputs, {
      equipmentAt: () => ({
        loopLowF: ASSUMPTIONS.loopLowF.value, loopHighF: ASSUMPTIONS.loopHighF.value,
        heatingSetpointF: ASSUMPTIONS.heatingSetpointF.value, coolingSetpointF: ASSUMPTIONS.coolingSetpointF.value,
      }),
    })).toEqual(base);
  });

  it('without gas: no boiler fires and no gas is burnt, and the loop cools', () => {
    const r = simulate(plant, inputs, { equipmentAt: (p) => (inside(p.t) ? { gasAvailable: false } : undefined) });
    r.steps.forEach((s, i) => {
      if (s.t < from) expect(s).toEqual(base.steps[i]);
      if (inside(s.t)) {
        expect(s.boilersFiring).toBe(0);
        expect(s.gasThermsH).toBe(0);
        expect(s.hotWaterGasThermsH).toBe(0);
      }
    });
    expect(Math.min(...r.steps.map((s) => s.loopSupplyF))).toBeLessThan(ASSUMPTIONS.loopLowF.value - 5);
    expect(base.steps.filter((s) => inside(s.t)).every((s) => s.gasThermsH > 0)).toBe(true);
  });

  it('without electricity: nothing electric runs, no heating or cooling is delivered, and the loop keeps its temperature', () => {
    const r = simulate(plant, inputs, { equipmentAt: (p) => (inside(p.t) ? { electricityAvailable: false } : undefined) });
    const during = r.steps.filter((s) => inside(s.t));
    expect(during.length).toBe(24);
    for (const s of during) {
      expect(s.electricKw).toBe(0);
      expect(s.plantKw).toBe(0);
      expect(s.boilersFiring).toBe(0);
      expect(s.heatRejectedKbtuH).toBe(0);
      expect(s.unmetHeatingKbtuH).toBe(s.heatingKbtuH);
      expect(s.unmetCoolingKbtuH).toBe(s.coolingKbtuH);
      expect(s.loopSupplyF).toBe(during[0].loopSupplyF);
      expect(Object.values(s.structures).every((x) => x.electricKw === 0)).toBe(true);
    }
    // With the lights and equipment off their heat is gone too: the rooms ask for more heating.
    const before = base.steps.filter((s) => inside(s.t));
    expect(during[0].heatingKbtuH).toBeGreaterThan(before[0].heatingKbtuH);
    // Power back: the plant picks up again.
    expect(r.steps[r.steps.length - 1].electricKw).toBeGreaterThan(500);
  });

  it('a loop setpoint and an indoor setpoint apply to the steps they are given for', () => {
    const low = simulate(plant, inputs, { equipmentAt: (p) => (inside(p.t) ? { loopLowF: 60 } : undefined) });
    expect(Math.min(...low.steps.filter((s) => inside(s.t)).map((s) => s.loopSupplyF))).toBeCloseTo(60, 1);
    expect(low.steps[low.steps.length - 1].loopSupplyF).toBeCloseTo(ASSUMPTIONS.loopLowF.value, 6);
    const cooler = simulate(plant, inputs, { equipmentAt: (p) => (inside(p.t) ? { heatingSetpointF: 66 } : undefined) });
    cooler.steps.forEach((s, i) => {
      if (inside(s.t)) expect(s.heatingKbtuH).toBeLessThan(base.steps[i].heatingKbtuH);
      else if (s.t < from) expect(s).toEqual(base.steps[i]);
    });
  });
});

describe('a simulation with nothing in it', () => {
  const r = run([]);

  it('is the baseline, and says so', () => {
    expect(r.comparison.identical).toBe(true);
    expect(r.items).toEqual([]);
    expect(findingIds(r)).toEqual(['no-change']);
    expect(r.findings[0].detail).toMatch(/Add weather, equipment, a lost utility, a sensor reading or a control/);
    expect(r.limits).toEqual([]);
  });

  it('gives the what-if baseline’s figures', () => {
    const old = runWhatIf({ building, weather: null, nowMs: WINTER });
    expect(r.comparison).toEqual(old.comparison);
  });

  it('is deterministic and survives being stored as JSON', () => {
    expect(run([])).toEqual(r);
    expect(JSON.parse(JSON.stringify(r))).toEqual(r);
  });

  it('labels every figure as modelled and lists the assumptions', () => {
    expect(r.outputDetail).toMatch(/modelled/);
    expect(r.outputDetail).toMatch(/not a measurement/);
    expect(r.assumptionsUsed.length).toBeGreaterThan(40);
    expect(r.weather.detail).toMatch(/generated from a Seattle climate profile/);
  });
});

describe('equipment out of service', () => {
  it('one item over the whole window is the what-if for that equipment', () => {
    const r = run([{ id: 'e', type: 'equipment', nodeId: BOILERS_ARTE, units: 1 }]);
    const old = runWhatIf({ building, weather: null, nowMs: WINTER, changes: { equipmentOut: { nodeId: BOILERS_ARTE, units: 1 } } });
    expect(r.comparison).toEqual(old.comparison);
    expect(r.equipment).toEqual([{ itemId: 'e', from: r.window.from, to: r.window.to, dependencies: old.dependencies }]);
    // The same findings, the drawing's one carrying the item it is about.
    expect(r.findings.map((f) => ({ ...f, itemIds: undefined, id: f.id.replace(/:e$/, '') }))).toEqual(old.findings);
    expect(finding(r, 'dependents:e')!.itemIds).toEqual(['e']);
  });

  it('several items, each with its own time: the model has what is left in service at every step', () => {
    const r = run([
      { id: 'aria', type: 'equipment', nodeId: BOILERS_ARIA, units: 1, when: range(0, 10) },
      { id: 'arte', type: 'equipment', nodeId: BOILERS_ARTE, when: range(6, 20) },
      { id: 'gen', type: 'equipment', nodeId: GENERATOR },
    ]);
    const available = (h: number) => rowAt(r, h).scenario.boilersAvailableMin;
    expect([0, 5.75, 6, 9.75, 10, 25.75, 26, 48].map(available)).toEqual([7, 7, 5, 5, 6, 6, 8, 8]);
    expect(rowsOf(r).every((row) => row.baseline.boilersAvailableMin === 8)).toBe(true);
    expect(r.equipment.map((e) => [e.itemId, (e.to - e.from) / HOUR])).toEqual([['aria', 10], ['arte', 20], ['gen', 48]]);
    expect(r.items.map((i) => i.model)).toEqual(['modelled', 'modelled', 'not-modelled']);
    // One finding per item from the drawing; the generator is named as something the model cannot follow.
    expect(findingIds(r)).toEqual(expect.arrayContaining(['dependents:aria', 'dependents:arte', 'dependents:gen', 'limit:equipment']));
    expect(finding(r, 'limit:equipment')!.detail).toMatch(/no counterpart for Emergency Generator/);
    expect(r.limits).toHaveLength(1);
  });

  it('the same node out twice at once: the larger number of units counts, not the sum', () => {
    const r = run([
      { id: 'one', type: 'equipment', nodeId: BOILERS_ARIA, units: 1 },
      { id: 'both', type: 'equipment', nodeId: BOILERS_ARIA, units: 2, when: range(10, 10) },
    ]);
    expect([0, 9.75, 10, 19.75, 20].map((h) => rowAt(r, h).scenario.boilersAvailableMin)).toEqual([7, 7, 6, 6, 7]);
  });

  it('boilers out add up across nodes and the control, and stop at every boiler of the block', () => {
    const r = run([
      { id: 'c', type: 'control', control: 'boilersOut', value: 3 },
      { id: 'e', type: 'equipment', nodeId: BOILERS_ARIA, when: range(4, 4) },
      { id: 'all', type: 'control', control: 'boilersOut', value: 8, when: range(20, 4) },
    ]);
    expect([0, 4, 8, 20, 24].map((h) => rowAt(r, h).scenario.boilersAvailableMin)).toEqual([5, 3, 5, 0, 5]);
  });

  it('shares of heat rejection multiply', () => {
    const r = run([
      { id: 'a', type: 'control', control: 'heatRejectionPct', value: 50 },
      { id: 'b', type: 'control', control: 'heatRejectionPct', value: 50, when: range(10, 10) },
      { id: 'cell', type: 'equipment', nodeId: COOLING_TOWERS, units: 1, when: range(12, 4) },
    ], FROM_NOW_48H, SUMMER);
    const full = plant.heatRejectionKbtuH;
    const capacity = (h: number) => rowAt(r, h).scenario.heatRejectionCapacityMinKbtuH;
    expect(capacity(0)).toBeCloseTo(full * 0.5, 1);
    expect(capacity(10)).toBeCloseTo(full * 0.25, 1);
    expect(capacity(12)).toBeCloseTo(full * 0.125, 1);
    expect(capacity(16)).toBeCloseTo(full * 0.25, 1);
    expect(capacity(20)).toBeCloseTo(full * 0.5, 1);
    expect(rowAt(r, 12).baseline.heatRejectionCapacityMinKbtuH).toBeCloseTo(full, 1);
  });

  it('chargers added and chargers out cancel: six more with the feeder out is the baseline', () => {
    const r = run([
      { id: 'more', type: 'control', control: 'extraEvChargers', value: 4 },
      { id: 'more2', type: 'control', control: 'extraEvChargers', value: 2 },
      { id: 'feeder', type: 'equipment', nodeId: EV_FEEDER },
    ]);
    expect(r.comparison.identical).toBe(true);
    const twelve = run([{ id: 'a', type: 'control', control: 'extraEvChargers', value: 4 }, { id: 'b', type: 'control', control: 'extraEvChargers', value: 2 }]);
    expect(twelve.comparison).toEqual(run([{ id: 'a', type: 'control', control: 'extraEvChargers', value: 6 }]).comparison);
  });

  it('refuses what the building cannot take, when it is run as when it is saved', () => {
    expect(() => run([{ id: 'x', type: 'equipment', nodeId: 'no-such-node' }])).toThrow(SimulationInputError);
    expect(() => run([{ id: 'x', type: 'equipment', nodeId: BOILERS_ARIA, units: 5 }])).toThrow(/has 2 boilers, not 5/);
    expect(() => run([{ id: 'x', type: 'sensor', sensorId: 'no-such-sensor', reading: { kind: 'offline' } }])).toThrow(/no sensor/);
    expect(() => run([{ id: 'x', type: 'control', control: 'boilersOut', value: 9 }])).toThrow(/from 0 to 8/);
  });
});

describe('weather and use of the space', () => {
  it('where two weather items are fully in effect, the last in the list wins', () => {
    const both = run([{ id: 'cold', type: 'weather', design: 'cold-snap' }, { id: 'hot', type: 'weather', design: 'heat-wave' }]);
    const hot = run([{ id: 'hot', type: 'weather', design: 'heat-wave' }]);
    for (const h of [6, 12, 30, 48]) expect(rowAt(both, h).scenario.outdoorF.mean).toBeCloseTo(rowAt(hot, h).scenario.outdoorF.mean, 6);
    expect(both.weather.scenarioChanged).toBe(true);
    expect(both.weather.scenarioDetail).toMatch(/cold snap design day.*; then a heat wave design day/);
  });

  it('a weather item with its own time eases in, holds, and eases back out after it ends', () => {
    const r = run([{ id: 'w', type: 'weather', offsetF: -20, when: range(10, 10) }]);
    const shift = (h: number) => rowAt(r, h).scenario.outdoorF.mean - rowAt(r, h).baseline.outdoorF.mean;
    expect(shift(9.75)).toBe(0);
    expect(shift(10)).toBe(0);
    expect(shift(13)).toBeCloseTo(-10, 1);
    expect(shift(16)).toBeCloseTo(-20, 1);
    expect(shift(19.75)).toBeCloseTo(-20, 1);
    expect(shift(23)).toBeCloseTo(-10, 1);
    expect(shift(26)).toBeCloseTo(0, 1);
    expect(shift(30)).toBe(0);
    expect(r.items[0].effect).toMatch(/eased in over 6 h and back out after it ends/);
  });

  it('for the use of a space, the last item in the list that applies wins', () => {
    const two = run([
      { id: 'busy', type: 'control', control: 'occupancy.hotel', value: 130 },
      { id: 'quiet', type: 'control', control: 'occupancy.hotel', value: 50 },
    ]);
    expect(two.comparison).toEqual(run([{ id: 'quiet', type: 'control', control: 'occupancy.hotel', value: 50 }]).comparison);
    // And only while it applies.
    const part = run([
      { id: 'busy', type: 'control', control: 'occupancy.hotel', value: 130 },
      { id: 'quiet', type: 'control', control: 'occupancy.hotel', value: 50, when: range(0, 24) },
    ]);
    const busy = run([{ id: 'busy', type: 'control', control: 'occupancy.hotel', value: 130 }]);
    expect(rowAt(part, 30).scenario.structureKw.aria).toBe(rowAt(busy, 30).scenario.structureKw.aria);
    expect(rowAt(part, 12).scenario.structureKw.aria).toBeLessThan(rowAt(busy, 12).scenario.structureKw.aria);
  });

  it('a control at what the baseline has changes nothing, and says so', () => {
    const r = run([
      { id: 'a', type: 'control', control: 'boilersOut', value: 0 },
      { id: 'b', type: 'control', control: 'heatRejectionPct', value: 100 },
      { id: 'c', type: 'control', control: 'occupancy.shops', value: 100 },
      { id: 'd', type: 'control', control: 'setpoint.loopLowF', value: 65 },
    ]);
    expect(r.comparison.identical).toBe(true);
    expect(r.items.map((i) => i.model)).toEqual(['no-effect', 'no-effect', 'no-effect', 'no-effect']);
    expect(findingIds(r)).toEqual(['no-model-run']);
  });
});

describe('a setpoint', () => {
  it('a lower loop setpoint holds the loop there in the scenario only — and the findings say which band they count against', () => {
    const r = run([{ id: 'low', type: 'control', control: 'setpoint.loopLowF', value: 60, when: range(12, 24) }]);
    expect(r.comparison.baseline.loopMinF).toBeCloseTo(65, 1);
    expect(r.comparison.scenario.loopMinF).toBeCloseTo(60, 1);
    expect(rowAt(r, 40).scenario.loopSupplyF.mean).toBeCloseTo(65, 1);
    expect(rowAt(r, 30).scenario.loopSupplyF.mean).toBeCloseTo(60, 1);
    expect(finding(r, 'limit:loop-setpoint')!.detail).toMatch(/usual 65–90 °F band/);
    expect(finding(r, 'limit:loop-setpoint')!.itemIds).toEqual(['low']);
    expect(r.items[0]).toMatchObject({ model: 'modelled', label: 'Loop low setpoint 60 °F', effect: 'The model runs with: Loop low setpoint 60 °F.' });
  });

  it('heating the rooms less uses less gas and less electricity', () => {
    const r = run([{ id: 'h', type: 'control', control: 'setpoint.heatingF', value: 66 }]);
    expect(r.comparison.delta.gasTherms).toBeLessThan(-50);
    expect(r.comparison.delta.electricityKwh).toBeLessThan(-100);
    expect(findingIds(r)).not.toContain('limit:loop-setpoint');
  });

  it('where two items set the same setpoint at once, the last in the list wins', () => {
    const r = run([
      { id: 'a', type: 'control', control: 'setpoint.loopLowF', value: 55 },
      { id: 'b', type: 'control', control: 'setpoint.loopLowF', value: 62 },
    ]);
    expect(r.comparison.scenario.loopMinF).toBeCloseTo(62, 1);
  });
});

describe('a utility lost', () => {
  it('gas: no boiler can fire and no gas is burnt while it is off; the drawing lists what hangs on the service', () => {
    const r = run([{ id: 'g', type: 'utility', utility: 'gas', when: range(4, 12) }]);
    for (const h of [4, 10, 15.75]) {
      expect(rowAt(r, h).scenario.boilersAvailableMin).toBe(0);
      expect(rowAt(r, h).scenario.gasThermsH.mean).toBe(0);
      expect(rowAt(r, h).baseline.gasThermsH.mean).toBeGreaterThan(0);
    }
    expect(rowAt(r, 3.75).scenario.boilersAvailableMin).toBe(8);
    expect(rowAt(r, 16).scenario.boilersAvailableMin).toBe(8);
    expect(r.comparison.scenario.unmetHeating.hours).toBeGreaterThan(0);
    expect(r.comparison.delta.gasTherms).toBeLessThan(0);

    const [u] = r.utilities;
    expect(u).toMatchObject({ itemId: 'g', utility: 'gas', basis: 'per the twin’s drawing', sources: [{ id: 'w22-gas-src', name: 'PSE Gas Service (9th Ave)' }] });
    expect(u.dependents.length).toBe(8);
    expect(u.hardCount).toBe(8);
    expect((u.to - u.from) / HOUR).toBe(12);
    expect(u.limits.join(' ')).toMatch(/make-up air units and kitchen equipment are not in the behaviour model/);
    expect(r.items[0]).toMatchObject({ model: 'partly', label: 'Gas supply lost', when: 'Starts after 4 h, lasts 12 h' });
    expect(finding(r, 'utility:g')).toMatchObject({ severity: 'watch', itemIds: ['g'] });
    expect(finding(r, 'utility:g')!.title).toMatch(/^Gas supply lost from Wed 8 am to Wed 8 pm: 8 items downstream, 8 with no other feed$/);
    expect(finding(r, 'limit:gas')).toMatchObject({ severity: 'info' });
    expect(finding(r, 'unmet-heating')!.severity).toBe('problem');
    expect(r.limits).toEqual([finding(r, 'limit:gas')!.detail]);
  });

  it('electricity: nothing electric runs, heating is not delivered, and the finding says why', () => {
    const r = run([{ id: 'p', type: 'utility', utility: 'electricity', when: range(4, 6) }]);
    for (const h of [4, 7, 9.75]) {
      const s = rowAt(r, h).scenario;
      expect(s.electricKw.mean).toBe(0);
      expect(s.boilersAvailableMin).toBe(0);
      expect(s.heatRejectionCapacityMinKbtuH).toBe(0);
      expect(s.unmetHeatingKbtuH.mean).toBe(s.heatingKbtuH.mean);
    }
    expect(rowAt(r, 10).scenario.electricKw.mean).toBeGreaterThan(500);
    expect(r.comparison.scenario.unmetHeating.hours).toBe(6);
    expect(r.comparison.delta.electricityKwh).toBeLessThan(-3000);

    const heating = finding(r, 'unmet-heating')!;
    expect(heating.severity).toBe('problem');
    expect(heating.detail).toMatch(/^With the electricity off the heat pumps do not run, so no heating is delivered: up to [\d,]+ kBtu\/h \(100 % of the heating load\) goes unmet for 6 h, between Wed 8 am and Wed 1:45 pm/);
    expect(heating.detail).not.toMatch(/reaches the 45 °F/);
    expect(heating.itemIds).toEqual(['p']);

    const [u] = r.utilities;
    expect(u.sources).toEqual([{ id: 'w22-elec-src', name: 'Seattle City Light Service Vault' }]);
    expect(u.dependents.length).toBe(23);
    // What the drawing shows on the generator too has another feed; the generator itself is not the utility.
    expect(u.dependents.filter((d) => d.dependency === 'other-feed').map((d) => d.otherFeeds)).toEqual([[expect.stringContaining('Emergency Generator')]]);
    expect(u.dependents.some((d) => d.id === GENERATOR)).toBe(false);
    expect(finding(r, 'limit:electricity')!.detail).toMatch(/does not know what the emergency generator carries/);
    expect(u.modelEffect).toMatch(/nothing electric working/);
  });

  it('a shortfall whose worst hour is not during the power cut keeps the model’s own wording', () => {
    // A short power cut in the mild afternoon, and a gas loss through the cold night: the night is the worst of it.
    const r = run([
      { id: 'p', type: 'utility', utility: 'electricity', when: range(10, 0.5) },
      { id: 'cold', type: 'weather', design: 'cold-snap' },
      { id: 'g', type: 'utility', utility: 'gas', when: range(16, 12) },
    ]);
    const heating = finding(r, 'unmet-heating')!;
    expect(heating.detail).toMatch(/^The loop falls to 45 °F and reaches the 45 °F at which heat pumps can no longer heat from it/);
    expect(heating.itemIds).toBeUndefined();
  });

  it('water: the model has none, so only the drawing answers — and the run says so', () => {
    const r = run([{ id: 'w', type: 'utility', utility: 'water' }]);
    expect(r.comparison.identical).toBe(true);
    expect(r.items[0]).toMatchObject({ model: 'not-modelled', label: 'Water supply lost', when: null });
    expect(r.utilities[0].dependents.length).toBe(17);
    expect(r.utilities[0].sources.map((s) => s.id)).toEqual(['w22-water-src']);
    expect(findingIds(r)).toEqual(['utility:w', 'no-model-run', 'limit:water']);
    expect(finding(r, 'utility:w')!.title).toBe('Water supply lost: 17 items downstream, 17 with no other feed');
    expect(finding(r, 'limit:water')!.detail).toMatch(/changes none of the modelled figures/);
  });

  it('a lost supply overrides what else is set, and only for its own time', () => {
    const r = run([
      { id: 'b', type: 'control', control: 'boilersOut', value: 2 },
      { id: 'g', type: 'utility', utility: 'gas', when: range(0, 2) },
    ]);
    expect([0, 1.75, 2].map((h) => rowAt(r, h).scenario.boilersAvailableMin)).toEqual([0, 0, 6]);
  });
});

describe('what a sensor is taken to read', () => {
  it('a reading that breaks a limit: the alarm the rules would raise, its level and when — as a finding', () => {
    const r = run([{ id: 's', type: 'sensor', sensorId: FREEZER, reading: { kind: 'value', value: 12 }, when: range(2, 5) }]);
    const [s] = r.sensors;
    expect(s).toMatchObject({ itemId: 's', sensorId: FREEZER, sensorName: 'Walk-In Freezer', unit: '°F', structureId: 'wfm', from: WINTER + 2 * HOUR, to: WINTER + 7 * HOUR });
    expect(s.alarms).toHaveLength(1);
    expect(s.alarms[0]).toMatchObject({ faultType: 'refrigeration-loss', severity: 'critical', startedAt: new Date(WINTER + 2 * HOUR).toISOString(), clearedAt: new Date(WINTER + 7 * HOUR).toISOString() });
    // The rule needs three samples above the limit: 10 minutes after the reading begins.
    expect(Date.parse(s.alarms[0].detectedAt)).toBe(WINTER + 2 * HOUR + 10 * 60_000);
    expect(s.alarms[0].threshold).toMatchObject({ value: 5, direction: 'above' });
    expect(s.note).toMatch(/would raise an alarm — critical/);

    const f = r.findings[0];
    expect(f).toMatchObject({ severity: 'problem', itemIds: ['s'], structureIds: ['wfm'] });
    expect(f.id).toMatch(/^sensor-alarm:s:refrigeration-loss:/);
    expect(f.title).toMatch(/^Would raise a critical alarm: Walk-In Freezer/);
    expect(f.detail).toMatch(/Nothing is raised by a simulation: no alert is created\.$/);
    // The plant model does not react to a reading.
    expect(r.comparison.identical).toBe(true);
    expect(r.items[0].model).toBe('not-modelled');
    expect(finding(r, 'limit:sensors')!.detail).toMatch(/behaviour model does not react/);
  });

  it('a reading inside the limits raises nothing — and that is said too', () => {
    const r = run([{ id: 'ok', type: 'sensor', sensorId: PRODUCE, reading: { kind: 'value', value: 72 } }]);
    expect(r.sensors[0].alarms).toEqual([]);
    expect(r.sensors[0].note).toMatch(/Produce reading 72 °F: the monitoring rules would raise no alarm\. Checked for the first 24 hours/);
    expect(finding(r, 'sensor-quiet:ok')).toMatchObject({ severity: 'info', title: 'Produce: no alarm would be raised' });
    expect(r.findings.every((f) => f.severity === 'info')).toBe(true);
  });

  it('a warning level, and a critical one, on the same kind of point', () => {
    // Zone temperature: warning above 80 °F, critical from 85 °F, each after 30 minutes.
    const warm = run([{ id: 's', type: 'sensor', sensorId: PRODUCE, reading: { kind: 'value', value: 82 } }]);
    expect(warm.sensors[0].alarms.map((a) => [a.faultType, a.severity])).toEqual([['hvac-zone-temp', 'warning']]);
    expect(Date.parse(warm.sensors[0].alarms[0].detectedAt)).toBe(WINTER + 25 * 60_000);
    expect(warm.sensors[0].alarms[0].clearedAt).toBeNull();
    expect(warm.findings[0].severity).toBe('watch');
    const hot = run([{ id: 's', type: 'sensor', sensorId: PRODUCE, reading: { kind: 'value', value: 86 } }]);
    expect(hot.sensors[0].alarms.map((a) => a.severity)).toEqual(['critical']);
    expect(hot.findings[0].severity).toBe('problem');
  });

  it('offline: a point that stops reporting; on a fire point that becomes critical', () => {
    const r = run([
      { id: 'fire', type: 'sensor', sensorId: SPRINKLER, reading: { kind: 'offline' } },
      { id: 'gate', type: 'sensor', sensorId: GATE_READER, reading: { kind: 'offline' }, when: range(1, 2) },
    ]);
    const [fire, gate] = r.sensors;
    expect(fire.alarms.map((a) => [a.faultType, a.severity, a.clearedAt])).toEqual([['sensor-offline', 'critical', null]]);
    expect(gate.alarms.map((a) => [a.faultType, a.severity])).toEqual([['sensor-offline', 'warning']]);
    expect(gate.alarms[0].clearedAt).toBe(new Date(WINTER + 3 * HOUR).toISOString());
    expect(r.items.map((i) => i.label)).toEqual(['P2 Sprinkler Flow — North not reporting', 'Resident Gate Reader not reporting']);
  });

  it('a point with no alarm rule on its value says so instead of staying silent', () => {
    const r = run([{ id: 'g', type: 'sensor', sensorId: GATE_READER, reading: { kind: 'value', value: 9999 } }]);
    expect(r.sensors[0].alarms).toEqual([]);
    expect(r.sensors[0].note).toMatch(/no alarm rule on its value/);
  });

  it('the same point forced twice at once: the last in the list wins', () => {
    const r = run([
      { id: 'hot', type: 'sensor', sensorId: PANEL, reading: { kind: 'value', value: 118 } },
      { id: 'fine', type: 'sensor', sensorId: PANEL, reading: { kind: 'value', value: 30 }, when: range(0, 30) },
    ]);
    expect(r.sensors.map((s) => s.alarms.filter((a) => a.faultType === 'electrical-overload').length)).toEqual([0, 0]);
    const alone = run([{ id: 'hot', type: 'sensor', sensorId: PANEL, reading: { kind: 'value', value: 118 } }]);
    expect(alone.sensors[0].alarms.map((a) => [a.faultType, a.severity])).toEqual([['electrical-overload', 'critical']]);
  });

  it('works for a window in the past and one that starts on a date', () => {
    const r = run(
      [{ id: 's', type: 'sensor', sensorId: FREEZER, reading: { kind: 'value', value: 20 }, when: range(24 * 40, 6) }],
      { start: { kind: 'date', date: '2025-01-01' }, length: { value: 3, unit: 'months' } },
    );
    expect(r.sensors[0].alarms.map((a) => a.severity)).toEqual(['critical']);
    expect(r.findings[0].detail).toMatch(/from Mon 10 Feb, 12 am/);
  });
});

describe('the window', () => {
  const resolved = (window: SimulationWindow, nowMs = WINTER) => resolveWindow(window, nowMs);

  it('from now, for a number of hours: now is snapped down to the model’s 15-minute grid', () => {
    const now = WINTER + 7 * 60_000 + 31_000;
    expect(resolved({ start: { kind: 'now' }, length: { value: 36, unit: 'hours' } }, now)).toEqual({ from: WINTER, to: WINTER + 36 * HOUR, hours: 36, anchor: now });
    const r = run([], { start: { kind: 'now' }, length: { value: 36, unit: 'hours' } }, now);
    expect(r.window).toEqual({ from: WINTER, to: WINTER + 36 * HOUR, hours: 36, label: 'From now, 36 hours' });
    expect(r.series.rows).toBe(36 * 4 + 1);
    expect(r.resolution).toBe('15min');
  });

  it('a past date for three months: midnight Seattle time to midnight three calendar months on', () => {
    const w = resolved({ start: { kind: 'date', date: '2026-01-01' }, length: { value: 3, unit: 'months' } });
    expect(new Date(w.from).toISOString()).toBe('2026-01-01T08:00:00.000Z'); // midnight PST
    expect(new Date(w.to).toISOString()).toBe('2026-04-01T07:00:00.000Z'); // midnight PDT
    expect(w.hours).toBe(90 * 24 - 1); // the clocks went forward on 8 March
    expect(windowLabel({ start: { kind: 'date', date: '2026-01-01' }, length: { value: 3, unit: 'months' } })).toBe('1 Jan 2026, 3 months');
    expect(lengthInWords(w.hours)).toBe('90 days');
  });

  it('months keep the day of the month, and the last day where the month is shorter', () => {
    const at = (date: string, months: number) => new Date(resolved({ start: { kind: 'date', date }, length: { value: months, unit: 'months' } }).to).toISOString();
    expect(at('2026-01-31', 1)).toBe('2026-02-28T08:00:00.000Z');
    expect(at('2024-01-31', 1)).toBe('2024-02-29T08:00:00.000Z');
    expect(at('2026-06-15', 12)).toBe('2027-06-15T07:00:00.000Z');
  });

  it('a day is 24 hours; from now for months keeps the time of day', () => {
    expect(resolved({ start: { kind: 'now' }, length: { value: 14, unit: 'days' } }).hours).toBe(336);
    const w = resolved({ start: { kind: 'now' }, length: { value: 2, unit: 'months' } });
    expect(new Date(w.to).toISOString()).toBe('2027-02-28T12:00:00.000Z'); // 30 December + 2 months → the last day of February, 4 am
  });

  it('366 days run; nothing longer gets past the schema', () => {
    const year = run([{ id: 'c', type: 'control', control: 'extraEvChargers', value: 6 }], { start: { kind: 'date', date: '2024-01-01' }, length: { value: 366, unit: 'days' } });
    expect(year.window.hours).toBe(366 * 24);
    expect(year.resolution).toBe('day');
    expect(year.series.rows).toBe(367); // 366 days and the last instant, which is the first of the next day
    expect(year.comparison.delta.electricityKwh).toBeGreaterThan(100_000);
    expect(finding(year, 'energy')!.title).toMatch(/^Over the 366 days:/);
    const twelve = run([], { start: { kind: 'date', date: '2024-01-01' }, length: { value: 12, unit: 'months' } });
    expect(twelve.window.hours).toBe(366 * 24);
  });

  it('keeps every step up to 14 days, hours up to 92 days, days beyond', () => {
    expect([1, 48, 14 * 24].map(resolutionFor)).toEqual(['15min', '15min', '15min']);
    expect([14 * 24 + 1, 15 * 24, 92 * 24].map(resolutionFor)).toEqual(['hour', 'hour', 'hour']);
    expect([92 * 24 + 1, 93 * 24, 366 * 24].map(resolutionFor)).toEqual(['day', 'day', 'day']);
    expect(run([], { start: { kind: 'now' }, length: { value: 14, unit: 'days' } }).resolution).toBe('15min');
    expect(run([], { start: { kind: 'now' }, length: { value: 15, unit: 'days' } }).resolution).toBe('hour');
    expect(run([], { start: { kind: 'now' }, length: { value: 3, unit: 'months' } }).resolution).toBe('hour');
    expect(run([], { start: { kind: 'now' }, length: { value: 4, unit: 'months' } }).resolution).toBe('day');
  });

  it('an item’s own time: cut off at the end of the window; "tonight" is the first night', () => {
    const w = resolved(FROM_NOW_48H);
    expect(itemSpan(undefined, w)).toEqual({ from: w.from, to: w.to, toEnd: true });
    expect(itemSpan(range(40, 100), w)).toEqual({ from: w.from + 40 * HOUR, to: w.to, toEnd: true });
    expect(itemSpan(range(2, 3), w)).toEqual({ from: w.from + 2 * HOUR, to: w.from + 5 * HOUR, toEnd: false });
    expect(itemSpan(range(48, 1), w)).toBeNull();
    // 4 am in Seattle: the night has begun, so tonight is now until 8 am.
    expect(itemSpan({ kind: 'tonight' }, w)).toEqual({ from: w.from, to: w.from + 4 * HOUR, toEnd: false });
    // From a date (midnight): until 8 am.
    const dated = resolved({ start: { kind: 'date', date: '2026-07-01' }, length: { value: 2, unit: 'days' } });
    expect(itemSpan({ kind: 'tonight' }, dated)).toEqual({ from: dated.from, to: dated.from + 8 * HOUR, toEnd: false });
    expect(whenLabel(range(0, 12))).toBe('The first 12 h');
    expect(whenLabel(range(240, 72))).toBe('Starts after 10 days, lasts 3 days');
    expect(whenLabel({ kind: 'tonight' })).toBe('The first night, 8 pm to 8 am');
    expect(whenLabel(undefined)).toBeNull();
  });

  it('an item whose time falls after the end does nothing, and the run says so', () => {
    // Noon in Seattle: tonight starts in 8 hours; the window is 2 hours long.
    const noon = Date.UTC(2026, 11, 30, 20);
    const r = run([{ id: 'b', type: 'control', control: 'boilersOut', value: 4, when: { kind: 'tonight' } }], { start: { kind: 'now' }, length: { value: 2, unit: 'hours' } }, noon);
    expect(r.comparison.identical).toBe(true);
    expect(r.items[0]).toMatchObject({ model: 'no-effect', effect: expect.stringMatching(/after the end of the window/) });
  });

  it('writes times with their date once a weekday no longer says which day', () => {
    expect(seattleDateClock(Date.UTC(2026, 0, 12, 11))).toBe('Mon 12 Jan, 3 am');
    expect(seattleDateClock(Date.UTC(2026, 6, 4, 19, 30))).toBe('Sat 4 Jul, 12:30 pm');
  });

  it('a past window is mostly generated weather, a coming one real where the source has it — and says which', () => {
    const history = Array.from({ length: 41 }, (_, i) => ({ time: new Date(WINTER - (40 - i) * HOUR).toISOString(), tempF: 40 }));
    const forecast = Array.from({ length: 24 }, (_, i) => ({ time: new Date(WINTER + i * HOUR).toISOString(), tempF: 41, precipPct: 20 }));
    const weather: SourceResult<WeatherData> = {
      status: 'ok', source: { name: 'test source', url: 'https://example.test', cadence: 'never' }, fetchedAt: new Date(WINTER).toISOString(),
      data: { station: 'KBFI', observedAt: new Date(WINTER).toISOString(), description: 'Cloudy', tempF: 40, humidityPct: 80, windMph: 5, history, forecast, alerts: [] },
    };
    const coming = runSimulation({ building, weather, nowMs: WINTER, simulation: { window: FROM_NOW_48H, items: [] } });
    expect(coming.weather.status).toBe('mixed');
    expect(coming.weather.points.real + coming.weather.points.forecast).toBeGreaterThan(80);
    expect(coming.weather.detail).toMatch(/real where it is published/);
    expect(rowsOf(coming)[0].weatherOrigin).toBe('real');
    expect(rowsOf(coming)[192].weatherOrigin).toBe('generated');
    const past = runSimulation({ building, weather, nowMs: WINTER, simulation: { window: { start: { kind: 'date', date: '2026-01-01' }, length: { value: 3, unit: 'months' } }, items: [] } });
    expect(past.weather.status).toBe('generated');
    expect(past.weather.points).toMatchObject({ real: 0, forecast: 0 });
    expect(past.weather.detail).toBe('Baseline outdoor temperature is generated from a Seattle climate profile.');
    expect(new Set(rowsOf(past).map((r) => r.weatherOrigin))).toEqual(new Set(['generated']));
    const down = runSimulation({ building, weather: { status: 'unavailable', source: weather.source, error: 'HTTP 503' }, nowMs: WINTER, simulation: { window: FROM_NOW_48H, items: [] } });
    expect(down.weather).toMatchObject({ status: 'generated', error: 'HTTP 503' });
    expect(down.weather.detail).toMatch(/weather source is not answering/);
  });
});

describe('the rows that are kept', () => {
  const items = [
    { id: 'w', type: 'weather' as const, design: 'cold-snap' as const, when: range(240, 72) },
    { id: 'b', type: 'control' as const, control: 'boilersOut' as const, value: 4, when: range(240, 72) },
  ];
  const window: SimulationWindow = { start: { kind: 'date', date: '2026-01-01' }, length: { value: 3, unit: 'months' } };
  const hourly = run(items, window);
  const rows = rowsOf(hourly);

  it('an hourly row holds four steps, starts on the hour, and the rows cover the window once', () => {
    expect(hourly.resolution).toBe('hour');
    expect(hourly.resolutionNote).toMatch(/rows kept are hours/);
    expect(rows.length).toBe(hourly.window.hours + 1);
    expect(rows.slice(0, -1).every((r) => r.steps === 4 && r.t % HOUR === 0)).toBe(true);
    expect(rows[rows.length - 1]).toMatchObject({ steps: 1, t: hourly.window.to });
    expect(sum(rows.map((r) => r.steps))).toBe(hourly.window.hours * 4 + 1);
    rows.forEach((r, i) => i > 0 && expect(r.t - rows[i - 1].t).toBe(HOUR));
  });

  it('totals of the rows add up to the run’s totals; peaks and extremes are the run’s', () => {
    for (const side of ['baseline', 'scenario'] as const) {
      const summary = hourly.comparison[side];
      // Each row's total is rounded (0.01 kWh, 0.001 therm): the sum is off by less than that per row.
      expect(Math.abs(sum(rows.map((r) => r[side].electricityKwh)) - summary.electricityKwh)).toBeLessThan(rows.length * 0.005);
      expect(Math.abs(sum(rows.map((r) => r[side].gasTherms)) - summary.gasTherms)).toBeLessThan(rows.length * 0.0005);
      expect(Math.abs(sum(rows.map((r) => r[side].unmetHeatingKbtu)) - summary.unmetHeating.totalKbtu)).toBeLessThan(rows.length * 0.05);
      expect(Math.max(...rows.map((r) => r[side].electricKw.peak))).toBeCloseTo(summary.peakKw, 1);
      expect(Math.min(...rows.map((r) => r[side].loopSupplyF.min))).toBeCloseTo(summary.loopMinF, 2);
      expect(Math.max(...rows.map((r) => r[side].loopSupplyF.max))).toBeCloseTo(summary.loopMaxF, 2);
      expect(Math.max(...rows.map((r) => r[side].unmetHeatingKbtuH.peak))).toBeCloseTo(summary.unmetHeating.peakKbtuH, 1);
      expect(Math.max(...rows.map((r) => r[side].boilersFiringPeak))).toBe(summary.boilersFiringPeak);
      expect(Math.max(...rows.map((r) => r[side].boilersNeededPeak))).toBe(summary.boilersNeededPeak);
      expect(Math.min(...rows.map((r) => r[side].boilersAvailableMin))).toBe(summary.boilersAvailableMin);
    }
    expect(hourly.comparison.scenario.unmetHeating.hours).toBeGreaterThan(10);
  });

  it('a row says what is honest for each measure: mean between lowest and highest, a peak at or above the mean', () => {
    for (const r of rows) {
      for (const side of [r.baseline, r.scenario]) {
        expect(side.outdoorF.min).toBeLessThanOrEqual(side.outdoorF.mean + 0.05);
        expect(side.outdoorF.max).toBeGreaterThanOrEqual(side.outdoorF.mean - 0.05);
        expect(side.loopSupplyF.min).toBeLessThanOrEqual(side.loopSupplyF.max);
        expect(side.electricKw.peak).toBeGreaterThanOrEqual(side.electricKw.mean - 0.05);
        expect(side.gasThermsH.peak).toBeGreaterThanOrEqual(side.gasThermsH.mean - 0.005);
        // kWh of an hour is its mean kW (of a last, single step: a quarter of it).
        expect(side.electricityKwh).toBeCloseTo(side.electricKw.mean * (r.steps / 4), 0);
      }
    }
  });

  it('the hourly rows are the full-resolution rows put together — the same run kept at 15 minutes says the same', () => {
    // 14 days of the same simulation keep every step; put together by the hour they must give the first 14 days of hourly rows.
    const short = run(items, { start: { kind: 'date', date: '2026-01-01' }, length: { value: 14, unit: 'days' } });
    expect(short.resolution).toBe('15min');
    const steps = rowsOf(short);
    for (const hour of [0, 100, 245, 250, 300, 335]) {
      const four = steps.filter((s) => s.t >= short.window.from + hour * HOUR && s.t < short.window.from + (hour + 1) * HOUR);
      const row = rows[hour];
      expect(four).toHaveLength(4);
      expect(row.scenario.electricKw.peak).toBe(Math.max(...four.map((s) => s.scenario.electricKw.mean)));
      expect(row.scenario.loopSupplyF.min).toBe(Math.min(...four.map((s) => s.scenario.loopSupplyF.mean)));
      expect(row.scenario.electricKw.mean).toBeCloseTo(sum(four.map((s) => s.scenario.electricKw.mean)) / 4, 0);
      expect(row.scenario.boilersAvailableMin).toBe(Math.min(...four.map((s) => s.scenario.boilersAvailableMin)));
      expect(row.baseline.gasTherms).toBeCloseTo(sum(four.map((s) => s.baseline.gasTherms)), 1);
    }
  });

  it('daily rows are Seattle calendar days, also across the change of the clocks', () => {
    const year = run([], { start: { kind: 'date', date: '2026-01-01' }, length: { value: 12, unit: 'months' } });
    const days = rowsOf(year);
    expect(year.resolution).toBe('day');
    expect(days.length).toBe(366); // 365 days and the last instant
    expect(days[0]).toMatchObject({ t: Date.parse('2026-01-01T08:00:00Z'), steps: 96 });
    expect(days.find((d) => d.t === Date.parse('2026-03-08T08:00:00Z'))!.steps).toBe(92); // 23 hours
    expect(days.find((d) => d.t === Date.parse('2026-11-01T07:00:00Z'))!.steps).toBe(100); // 25 hours
    expect(days.find((d) => d.t === Date.parse('2026-07-04T07:00:00Z'))!.steps).toBe(96);
    expect(sum(days.map((d) => d.steps))).toBe(365 * 96 + 1);
    expect(Math.abs(sum(days.map((d) => d.baseline.electricityKwh)) - year.comparison.baseline.electricityKwh)).toBeLessThan(2);
    expect(Math.abs(sum(days.map((d) => d.baseline.gasTherms)) - year.comparison.baseline.gasTherms)).toBeLessThan(0.2);
  });

  it('is stored as columns and unpacks to the same rows', () => {
    expect(hourly.series.rows).toBe(rows.length);
    expect(hourly.series.weatherOrigin).toHaveLength(rows.length);
    expect(Object.keys(hourly.series.scenario)).toEqual(expect.arrayContaining(['outdoorF.mean', 'outdoorF.min', 'electricKw.peak', 'electricityKwh', 'structureKw.aria']));
    expect(unpackSeries(packSeries(rows, 'hour'))).toEqual(rows);
    // Every step kept: the columns that would repeat the mean are left out, and come back on unpacking.
    const short = run([]);
    expect(Object.keys(short.series.baseline).some((k) => /\.(min|max|peak)$/.test(k))).toBe(false);
    const step = rowsOf(short)[5].baseline;
    expect(step.outdoorF).toEqual({ mean: step.outdoorF.mean, min: step.outdoorF.mean, max: step.outdoorF.mean });
    expect(step.electricKw).toEqual({ mean: step.electricKw.mean, peak: step.electricKw.mean });
    expect(unpackSeries(packSeries(rowsOf(short), '15min'))).toEqual(rowsOf(short));
  });

  it('a stored run stays small enough to send: well under a megabyte for every window', () => {
    const kB = (r: unknown) => JSON.stringify(r).length / 1024;
    expect(kB(run([{ id: 'w', type: 'weather', design: 'cold-snap' }, { id: 'g', type: 'utility', utility: 'gas' }]))).toBeLessThan(120); // 48 hours
    expect(kB(run(items, { start: { kind: 'now' }, length: { value: 14, unit: 'days' } }))).toBeLessThan(450);
    expect(kB(hourly)).toBeLessThan(900); // 92 days would be about as large
    expect(kB(run(items, { start: { kind: 'now' }, length: { value: 92, unit: 'days' } }))).toBeLessThan(900);
    expect(kB(run(items, { start: { kind: 'now' }, length: { value: 366, unit: 'days' } }))).toBeLessThan(250);
  });

  it('puts steps together exactly as asked', () => {
    const two = aggregateSeries(
      [{ ...blank(0), electricKw: 100, loopSupplyF: 60 }, { ...blank(15 * 60_000), electricKw: 300, loopSupplyF: 70 }],
      [blank(0), blank(15 * 60_000)], ['real', 'generated'], 'hour', 15,
    );
    expect(two).toHaveLength(1);
    expect(two[0]).toMatchObject({ t: 0, steps: 2, weatherOrigin: 'mixed' });
    expect(two[0].baseline.electricKw).toEqual({ mean: 200, peak: 300 });
    expect(two[0].baseline.electricityKwh).toBe(100); // 100 kW and 300 kW for a quarter hour each
    expect(two[0].baseline.loopSupplyF).toEqual({ mean: 65, min: 60, max: 70 });
  });
});

function blank(t: number) {
  return {
    t, outdoorF: 50, loopSupplyF: 65, loopReturnF: 66, heatingKbtuH: 0, coolingKbtuH: 0, unmetHeatingKbtuH: 0, unmetCoolingKbtuH: 0,
    boilersFiring: 0, boilersAvailable: 8, boilersNeeded: 0, heatRejectedKbtuH: 0, heatRejectionCapacityKbtuH: 8400, heatRejectionNeededKbtuH: 0,
    gasThermsH: 0, electricKw: 0, structureKw: { aria: 0 },
  };
}

describe('a run in the shape the existing charts and the cost block take', () => {
  it('carries the rows, the comparison and the findings of the run', () => {
    const r = run([{ id: 'w', type: 'weather', design: 'cold-snap' }, { id: 'e', type: 'equipment', nodeId: BOILERS_ARIA }]);
    const w = toWhatIfResponse(r);
    expect(w.hours).toBe(48);
    expect(w.nowMs).toBe(r.window.from);
    expect(w.baseline.rows).toHaveLength(193);
    expect(w.scenario.rows).toHaveLength(193);
    expect(w.inputs.baseline).toHaveLength(193);
    expect(w.inputs.weatherChanged).toBe(true);
    expect(w.inputs.scenario[100].origin).toBe('generated');
    expect(w.comparison).toBe(r.comparison);
    expect(w.findings.map((f) => f.id)).toEqual(findingIds(r));
    expect(w.changeList.map((c) => c.label)).toEqual(['Cold snap: 20–32 °F', 'Out of service: Aria Roof Boilers B-1/2']);
    expect(w.dependencies).toBe(r.equipment[0].dependencies);
    expect(w.plant).toEqual(r.plant);
    // At full resolution the rows are the model's own steps.
    const old = runWhatIf({ building, weather: null, nowMs: WINTER, changes: { weather: 'cold-snap', equipmentOut: { nodeId: BOILERS_ARIA } } });
    expect(w.scenario.rows).toEqual(old.scenario.rows);
    expect(w.baseline.rows).toEqual(old.baseline.rows);
  });

  it('for hourly rows: means of what is continuous, the peak of a shortfall', () => {
    const r = run([{ id: 'g', type: 'utility', utility: 'gas' }], { start: { kind: 'now' }, length: { value: 20, unit: 'days' } });
    const w = toWhatIfResponse(r);
    const rows = rowsOf(r);
    expect(w.scenario.rows).toHaveLength(rows.length);
    expect(w.scenario.rows[30].electricKw).toBe(rows[30].scenario.electricKw.mean);
    expect(w.scenario.rows[30].unmetHeatingKbtuH).toBe(rows[30].scenario.unmetHeatingKbtuH.peak);
    expect(w.scenario.rows[30].boilersAvailable).toBe(0);
    expect(w.outage).toBeNull();
  });
});

describe('several kinds of items in one simulation', () => {
  it('a past date for three months with two pieces of equipment, a gas loss and a forced reading', () => {
    const r = run(
      [
        { id: 'aria', type: 'equipment', nodeId: BOILERS_ARIA, when: range(24 * 10, 24 * 5) },
        { id: 'gen', type: 'equipment', nodeId: GENERATOR, when: range(24 * 20, 24) },
        { id: 'gas', type: 'utility', utility: 'gas', when: range(24 * 30, 12) },
        { id: 'freezer', type: 'sensor', sensorId: FREEZER, reading: { kind: 'value', value: 15 }, when: range(24 * 30, 12) },
      ],
      { start: { kind: 'date', date: '2026-01-01' }, length: { value: 3, unit: 'months' } },
    );
    expect(r.resolution).toBe('hour');
    expect(r.items.map((i) => [i.itemId, i.type, i.model])).toEqual([
      ['aria', 'equipment', 'modelled'], ['gen', 'equipment', 'not-modelled'], ['gas', 'utility', 'partly'], ['freezer', 'sensor', 'not-modelled'],
    ]);
    expect(rowAt(r, 24 * 12).scenario.boilersAvailableMin).toBe(6);
    expect(rowAt(r, 24 * 30 + 3).scenario.boilersAvailableMin).toBe(0);
    expect(rowAt(r, 24 * 31).scenario.boilersAvailableMin).toBe(8);
    expect(r.equipment).toHaveLength(2);
    expect(r.utilities).toHaveLength(1);
    expect(r.sensors).toHaveLength(1);
    // Worst first.
    const rank = { problem: 0, watch: 1, info: 2 };
    r.findings.forEach((f, i) => i > 0 && expect(rank[f.severity]).toBeGreaterThanOrEqual(rank[r.findings[i - 1].severity]));
    expect(r.findings[0].severity).toBe('problem');
    expect(findingIds(r)).toEqual(expect.arrayContaining(['dependents:aria', 'dependents:gen', 'utility:gas', 'limit:equipment', 'limit:gas', 'limit:sensors']));
    expect(r.limits).toHaveLength(3);
    // Times in a long run carry their date.
    expect(finding(r, 'utility:gas')!.title).toMatch(/from Sat 31 Jan, 12 am to Sat 31 Jan, 12 pm/);
    expect(finding(r, 'energy')!.title).toMatch(/^Over the 90 days:/);
    // Every finding about particular items names them, and they exist.
    const known = new Set(r.items.map((i) => i.itemId));
    for (const f of r.findings) for (const id of f.itemIds ?? []) expect(known.has(id)).toBe(true);
  });

  it('a year of it is computed in well under the few seconds a request has', () => {
    const started = performance.now();
    const r = run(
      [{ id: 'w', type: 'weather', offsetF: -5 }, { id: 'b', type: 'control', control: 'boilersOut', value: 2 }, { id: 'g', type: 'utility', utility: 'gas', when: range(24 * 100, 48) }],
      { start: { kind: 'date', date: '2026-01-01' }, length: { value: 366, unit: 'days' } },
    );
    expect(performance.now() - started).toBeLessThan(5000);
    expect(r.series.rows).toBe(367);
    expect(r.window.hours).toBe(366 * 24);
    expect(r.comparison.scenario.unmetHeating.hours).toBeGreaterThan(0);
  });
});

describe('the day counts', () => {
  it('says long windows in days, short ones in hours', () => {
    expect([1, 48, 71, 72, 73, 336, 2159, 8784].map(lengthInWords)).toEqual(['1 hour', '48 hours', '71 hours', '3 days', '3 days', '14 days', '90 days', '366 days']);
    expect(DAY).toBe(24 * HOUR);
  });
});

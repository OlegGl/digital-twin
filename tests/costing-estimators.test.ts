/**
 * Costing estimators (src/lib/costing): every dollar figure is a range built
 * from quantity × rate, scales with how long the fault runs, is zero where
 * nothing deviates, names the tariffs and assumptions it rests on, and is
 * marked as including demo estimates as soon as one input is generated.
 */
import { describe, expect, it } from 'vitest';
import {
  buildCostBook, defaultAssumptions, defaultCostBook, defaultTariffs, energyBaseline, estimateFaultCost, estimateIncidentCost,
  estimatePredictionCost, estimateWhatIfCost, faultExcess, likelyFault, locateSensor, summariseCosts, type CostBook, type CostEstimate,
} from '@/lib/costing';
import { buildPlant, compareWithReported, typicalYear } from '@/lib/model';
import { getScenario, SCENARIOS } from '@/lib/monitoring/scenarios';
import type { Alert, ScenarioId } from '@/lib/monitoring/types';
import { MoneySchema, type Money } from '@/lib/platform';
import type { Prediction } from '@/lib/predict/types';
import { WHATIF_ASSUMPTIONS, runWhatIf } from '@/lib/whatif';
import { DAY0, HOUR, MIN, evaluate, westlake } from './helpers';

const NOW = DAY0 + 21 * HOUR;
const book = defaultCostBook();

/** The alert a scenario raises once it has run for `minutes` (default: the simulator's backdate). */
function scenarioAlert(id: ScenarioId, minutes = getScenario(id).backdateMinutes, now = NOW): Alert {
  const alerts = evaluate(westlake, now, { [id]: { startedAt: now - minutes * MIN } });
  expect(alerts).toHaveLength(1);
  return alerts[0];
}

/** A book in which every rate is configured (as an administrator would leave it). */
function configuredBook(): CostBook {
  return buildCostBook({
    tenantId: 'tenant-demo',
    tariffs: defaultTariffs().map((t) => ({ ...t, origin: 'configured' as const })),
    assumptions: defaultAssumptions().map((a) => ({ ...a, origin: 'configured' as const })),
  });
}

function ordered(m: Money | undefined) {
  expect(m).toBeDefined();
  expect(MoneySchema.safeParse(m).success).toBe(true);
  expect(m!.low).toBeLessThanOrEqual(m!.expected);
  expect(m!.expected).toBeLessThanOrEqual(m!.high);
}

function wellFormed(e: CostEstimate) {
  ordered(e.money);
  for (const l of e.lines) {
    expect(l.amount.low).toBeLessThanOrEqual(l.amount.expected);
    expect(l.amount.expected).toBeLessThanOrEqual(l.amount.high);
    // Every line is a quantity × a rate, each with a unit and an origin.
    for (const t of [l.quantity, l.rate, ...l.factors, ...l.uses]) {
      expect(t.unit).not.toBe('');
      expect(['real', 'configured', 'generated']).toContain(t.origin);
      expect(Number.isFinite(t.low) && Number.isFinite(t.expected) && Number.isFinite(t.high)).toBe(true);
    }
  }
  // The headline is the sum of the lines (faults) and its basis names stored rows.
  expect(e.money.basis.length).toBeGreaterThan(0);
  for (const id of e.money.basis) expect(id).toMatch(/^(tariff|assumption):tenant-demo:/);
  const ids = new Set(e.lines.flatMap((l) => [l.quantity, l.rate, ...l.factors, ...l.uses].flatMap((t) => (t.id ? [t.id] : []))));
  for (const id of ids) expect(e.money.basis).toContain(id);
  expect(e.assumptionsUsed.map((r) => r.id).sort()).toEqual([...ids].sort());
}

describe('(a) cost of an active fault — the ten scenarios', () => {
  for (const scenario of SCENARIOS) {
    it(`${scenario.id}: a range with a breakdown, growing while it continues`, () => {
      const alert = scenarioAlert(scenario.id);
      const e = estimateFaultCost(alert, { book, building: westlake, now: NOW });
      wellFormed(e);
      expect(e.kind).toBe('fault');
      expect(e.accruing).toBe(true);
      expect(e.money.expected).toBeGreaterThan(0);
      const sum = e.lines.reduce((s, l) => s + l.amount.expected, 0);
      expect(e.money.expected).toBeCloseTo(sum, 6);
      // Never a single confident number: the range has width.
      expect(e.money.high).toBeGreaterThan(e.money.low);
      // Labour to fix it is always there; critical faults are an emergency call-out.
      const labour = e.lines.find((l) => l.group === 'labour')!;
      expect(labour).toBeDefined();
      expect(labour.factors.some((f) => f.key === 'labour.emergency.multiplier')).toBe(alert.severity === 'critical');
      ordered(e.perHour);
      ordered(e.perDay);
      expect(e.perDay!.expected).toBeGreaterThanOrEqual(e.perHour!.expected);
      expect(e.perDay!.high).toBeGreaterThan(0);
      // Demo defaults and generated readings: marked as such.
      expect(e.mark).toBe('generated');
      expect(e.markLabel).toBe('Includes demo estimates');
      expect(e.origins.generated).toBeGreaterThan(0);
    });
  }

  it('grows with duration: the same fault later costs at least as much, and more at the high end', () => {
    for (const scenario of SCENARIOS) {
      const alert = scenarioAlert(scenario.id);
      const at = (hoursLater: number) => estimateFaultCost(alert, { book, building: westlake, now: NOW + hoursLater * HOUR }).money;
      const [a, b, c] = [at(0), at(6), at(30)];
      for (const k of ['low', 'expected', 'high'] as const) {
        expect(b[k], `${scenario.id} ${k}`).toBeGreaterThanOrEqual(a[k] - 1e-9);
        expect(c[k], `${scenario.id} ${k}`).toBeGreaterThanOrEqual(b[k] - 1e-9);
      }
      // An overload with no trip adds only energy; everything else has more to lose.
      expect(c.high, scenario.id).toBeGreaterThan(a.high);
    }
  });

  it('per hour and per day are what the next hour and day add', () => {
    // A power loss costs the same every hour (the leak rates follow the point's expected profile through the day).
    const alert = scenarioAlert('power-loss');
    const ctx = { book, building: westlake, now: NOW };
    const e = estimateFaultCost(alert, ctx);
    const later = estimateFaultCost(alert, { ...ctx, now: NOW + HOUR });
    expect(later.money.expected - e.money.expected).toBeCloseTo(e.perHour!.expected, 6);
    expect(later.money.high - e.money.high).toBeCloseTo(e.perHour!.high, 6);
    const dayLater = estimateFaultCost(alert, { ...ctx, now: NOW + 24 * HOUR });
    expect(dayLater.money.expected - e.money.expected).toBeCloseTo(e.perDay!.expected, 6);
    expect(e.perDay!.expected).toBeCloseTo(24 * e.perHour!.expected, 6);
    // Labour is not part of the hourly figure.
    expect(e.perHour!.expected).toBeCloseTo(e.lines.find((l) => l.id === 'downtime')!.amount.expected / e.hours!, 6);
  });

  it('water leak: gallons over expected × the water and sewer tariffs', () => {
    const alert = scenarioAlert('water-leak');
    const site = locateSensor(westlake, alert.sensorId)!;
    const excess = faultExcess(alert, site, NOW);
    expect(excess.value).toBeGreaterThan(4); // the scenario adds 6 GPM
    expect(excess.value).toBeLessThan(8);
    const e = estimateFaultCost(alert, { book, building: westlake, now: NOW });
    const water = e.lines.find((l) => l.id === 'water')!;
    const hours = e.hours!;
    expect(water.quantity.unit).toBe('CCF');
    expect(water.quantity.expected).toBeCloseTo((excess.value * 60 * hours) / 748, 6);
    expect(water.rate.key).toBe('tariff.water');
    expect(water.amount.expected).toBeCloseTo(water.quantity.expected * book.rates['tariff.water'].value, 6);
    expect(e.lines.find((l) => l.id === 'sewer')!.rate.key).toBe('tariff.sewer');
    // Damage is capped at the floor's area.
    const far = estimateFaultCost(alert, { book, building: westlake, now: NOW + 5000 * HOUR });
    expect(far.lines.find((l) => l.id === 'water-damage')!.quantity.high).toBe(site.floorAreaSqFt);
  });

  it('gas leak: therms over expected × the gas tariff, and the area is closed', () => {
    const e = estimateFaultCost(scenarioAlert('gas-leak'), { book, building: westlake, now: NOW });
    const gas = e.lines.find((l) => l.id === 'gas')!;
    expect(gas.rate.key).toBe('tariff.gas');
    expect(gas.quantity.unit).toBe('therms');
    expect(gas.quantity.expected / e.hours!).toBeGreaterThan(5); // about 8 therms/h over expected
    expect(e.lines.some((l) => l.id === 'downtime' && l.rate.key === 'downtime.hotel')).toBe(true);
  });

  it('electrical overload: kW over expected × the energy tariff, and a one-off demand charge', () => {
    const e = estimateFaultCost(scenarioAlert('electrical-overload'), { book, building: westlake, now: NOW });
    expect(e.lines.find((l) => l.id === 'extra-energy')!.rate.key).toBe('tariff.electricity.energy');
    const demand = e.lines.find((l) => l.id === 'demand')!;
    expect(demand.rate.key).toBe('tariff.electricity.demand');
    expect(demand.amount.low).toBe(0); // it may not coincide with the month's peak
    // The demand charge is not time-scaled.
    const later = estimateFaultCost(scenarioAlert('electrical-overload'), { book, building: westlake, now: NOW + 10 * HOUR });
    expect(later.lines.find((l) => l.id === 'demand')!.amount.expected).toBeCloseTo(demand.amount.expected, 6);
  });

  it('business impact is scaled by the floor area the point watches and the use of the space', () => {
    const ballroom = estimateFaultCost(scenarioAlert('hvac-zone-overheat'), { book, building: westlake, now: NOW });
    const line = ballroom.lines.find((l) => l.id === 'downtime')!;
    expect(line.rate.key).toBe('downtime.event'); // the Rainier Ballroom is an event space
    const site = locateSensor(westlake, getScenario('hvac-zone-overheat').sensorId)!;
    expect(site.use).toBe('event');
    expect(line.quantity.expected).toBeCloseTo((site.affectedSqFt / 1000) * ballroom.hours!, 6);
    expect(site.affectedSqFt).toBeCloseTo(site.floorAreaSqFt / site.peersOnFloor, 6);

    const power = estimateFaultCost(scenarioAlert('power-loss'), { book, building: westlake, now: NOW });
    expect(power.lines.find((l) => l.id === 'downtime')!.rate.key).toBe('downtime.retail');
    const freezer = estimateFaultCost(scenarioAlert('refrigeration-loss'), { book, building: westlake, now: NOW + 30 * HOUR });
    const spoilage = freezer.lines.find((l) => l.id === 'spoilage')!;
    expect(spoilage.quantity.high).toBe(1); // all of the stock, never more
    expect(spoilage.amount.high).toBe(book.rates['spoilage.case.value'].high);
  });

  it('zero when nothing deviates: no excess means no waste and no damage', () => {
    const alert = scenarioAlert('water-leak');
    const flat = { ...alert, currentValue: alert.threshold!.expected! };
    const e = estimateFaultCost(flat, { book, building: westlake, now: NOW });
    expect(e.lines.filter((l) => l.group !== 'labour')).toEqual([]);
    expect(e.perHour).toMatchObject({ low: 0, expected: 0, high: 0 });
    expect(e.perDay).toMatchObject({ low: 0, expected: 0, high: 0 });

    const gas = scenarioAlert('gas-leak');
    const site = locateSensor(westlake, gas.sensorId)!;
    const expected = faultExcess(gas, site, NOW).expected!;
    const calm = estimateFaultCost({ ...gas, severity: 'warning', currentValue: expected }, { book, building: westlake, now: NOW });
    expect(calm.lines.filter((l) => l.group === 'energy')).toEqual([]);
  });

  it('zero duration: only the call-out', () => {
    const alert = scenarioAlert('power-loss');
    const e = estimateFaultCost(alert, { book, building: westlake, now: new Date(alert.startedAt).getTime() });
    expect(e.hours).toBe(0);
    for (const l of e.lines.filter((x) => x.group !== 'labour')) expect(l.amount).toEqual({ low: 0, expected: 0, high: 0 });
    expect(e.money.expected).toBeCloseTo(e.lines.find((l) => l.group === 'labour')!.amount.expected, 6);
  });

  it('a cleared fault stops accruing and is costed for the time it ran', () => {
    const alert = scenarioAlert('power-loss');
    const started = new Date(alert.startedAt).getTime();
    const cleared: Alert = { ...alert, condition: 'cleared', clearedAt: new Date(started + 2 * HOUR).toISOString(), currentValue: 12 };
    const e = estimateFaultCost(cleared, { book, building: westlake, now: started + 50 * HOUR });
    expect(e.accruing).toBe(false);
    expect(e.hours).toBeCloseTo(2, 6);
    expect(e.perHour).toBeUndefined();
    expect(e.perDay).toBeUndefined();
    expect(e.headline).toBe('Cost of this fault');
  });

  it('without the building configuration only energy and labour are estimated, and it says so', () => {
    const e = estimateFaultCost(scenarioAlert('power-loss'), { book, building: null, now: NOW });
    expect(e.lines.map((l) => l.group)).toEqual(['labour']);
    expect(e.notes.join(' ')).toMatch(/not in the building configuration/);
  });
});

describe('origins propagate', () => {
  it('any generated input marks the result as including demo estimates', () => {
    const alert = scenarioAlert('water-leak');
    const all = configuredBook();
    // Configured rates and real readings: no demo estimate anywhere.
    const clean = estimateFaultCost(alert, { book: all, building: westlake, now: NOW, readings: 'real' });
    // (real readings have no generated profile; the leak rule carries its own baseline)
    expect(clean.origins.generated).toBe(0);
    expect(clean.mark).toBe('configured');
    expect(clean.markLabel).toBe('From your configured rates');

    // The same rates on generated readings: the quantity is a demo figure.
    const generatedReadings = estimateFaultCost(alert, { book: all, building: westlake, now: NOW, readings: 'test' });
    expect(generatedReadings.mark).toBe('generated');

    // Real readings, one demo tariff left: still marked.
    const oneDemo = buildCostBook({
      tenantId: 'tenant-demo',
      tariffs: defaultTariffs().map((t) => ({ ...t, origin: t.kind === 'water' ? ('generated' as const) : ('configured' as const) })),
      assumptions: defaultAssumptions().map((a) => ({ ...a, origin: 'configured' as const })),
    });
    const e = estimateFaultCost(alert, { book: oneDemo, building: westlake, now: NOW, readings: 'real' });
    expect(e.mark).toBe('generated');
    expect(e.lines.find((l) => l.id === 'water')!.rate.origin).toBe('generated');
    expect(e.lines.find((l) => l.id === 'labour')!.rate.origin).toBe('configured');
  });

  it('the built-in defaults are all demo estimates — none is presented as real', () => {
    for (const r of Object.values(book.rates)) {
      expect(r.origin, r.key).toBe('generated');
      expect(r.low).toBeLessThanOrEqual(r.value);
      expect(r.value).toBeLessThanOrEqual(r.high);
      expect(r.notes, r.key).toBeTruthy();
    }
    for (const key of ['tariff.electricity.energy', 'tariff.electricity.demand', 'tariff.gas', 'tariff.water', 'tariff.sewer']) {
      expect(book.rates[key].notes).toMatch(/Demo estimate — replace with the utility’s published schedule/);
      expect(book.rates[key].reference).toBeTruthy();
    }
    // No carbon price by default: "not included".
    expect(book.rates['tariff.carbon'].value).toBe(0);
  });
});

function prediction(sensorId: string, overrides: Partial<Prediction> = {}): Prediction {
  const site = locateSensor(westlake, sensorId)!;
  return {
    sensorId, sensorName: site.sensor.name, sensorType: site.sensor.type, unit: site.sensor.unit, floorId: site.floor.id, floorName: site.floor.name,
    kind: 'drifting-up', actual: 0, expected: -5, band: { low: -6, high: -4 }, residual: 5, slopePerHour: 3,
    limit: { value: 5, direction: 'above', label: 'High limit 5 °F' }, etaHours: 2, etaRangeHours: [1, 4],
    startedAt: new Date(NOW - HOUR).toISOString(), confidence: 'medium', reason: '', summary: '', origin: 'test', expectedBasis: 'profile', expectedDetail: '',
    ...overrides,
  };
}

describe('(b) an early warning: if ignored against act now', () => {
  const freezer = getScenario('refrigeration-loss').sensorId;

  it('saving = probability × consequence − planned work, as a range, with the probability visible', () => {
    const e = estimatePredictionCost(prediction(freezer), { book, building: westlake, now: NOW });
    wellFormed(e);
    ordered(e.ifIgnored);
    ordered(e.actNow);
    expect(e.kind).toBe('prediction');
    expect(e.probability).toMatchObject({ low: 0.3, expected: 0.6, high: 0.85, key: 'prob.refrigeration-loss' });
    const side = (s: 'if-ignored' | 'act-now') => e.lines.filter((l) => l.side === s);
    expect(side('if-ignored').length).toBeGreaterThan(0);
    expect(side('act-now').map((l) => l.group).sort()).toEqual(['labour', 'parts']);
    // Every "if ignored" line carries the probability as a factor.
    for (const l of side('if-ignored')) expect(l.factors.some((f) => f.key === 'prob.refrigeration-loss')).toBe(true);
    // Planned labour has no emergency multiplier; the failure's call-out has.
    expect(side('act-now').find((l) => l.group === 'labour')!.factors).toEqual([]);
    expect(side('if-ignored').find((l) => l.group === 'labour')!.factors.some((f) => f.key === 'labour.emergency.multiplier')).toBe(true);
    const sum = (s: 'if-ignored' | 'act-now', k: 'low' | 'expected' | 'high') => side(s).reduce((t, l) => t + l.amount[k], 0);
    expect(e.ifIgnored!.expected).toBeCloseTo(sum('if-ignored', 'expected'), 6);
    expect(e.actNow!.expected).toBeCloseTo(sum('act-now', 'expected'), 6);
    expect(e.money.expected).toBeCloseTo(e.ifIgnored!.expected - e.actNow!.expected, 6);
    // The low end sets the cheapest failure against the dearest repair.
    expect(e.money.low).toBeCloseTo(e.ifIgnored!.low - e.actNow!.high, 6);
    expect(e.money.high).toBeCloseTo(e.ifIgnored!.high - e.actNow!.low, 6);
    expect(e.money.basis).toContain(book.rates['prob.refrigeration-loss'].id);
    expect(e.mark).toBe('generated');
  });

  it('a higher probability raises the saving; no projected crossing lowers it', () => {
    const base = estimatePredictionCost(prediction(freezer), { book, building: westlake, now: NOW });
    const sure = buildCostBook({
      tenantId: 'tenant-demo',
      assumptions: defaultAssumptions().map((a) => (a.key === 'prob.refrigeration-loss' ? { ...a, low: 0.9, value: 0.95, high: 1 } : a)),
    });
    expect(estimatePredictionCost(prediction(freezer), { book: sure, building: westlake, now: NOW }).money.expected).toBeGreaterThan(base.money.expected);
    const off = estimatePredictionCost(prediction(freezer, { kind: 'off-expected', etaHours: undefined, etaRangeHours: undefined }), { book, building: westlake, now: NOW });
    expect(off.ifIgnored!.expected).toBeCloseTo(base.ifIgnored!.expected * 0.5, 6);
    expect(off.probability!.expected).toBeCloseTo(0.3, 6);
  });

  it('maps a point to the fault it would become', () => {
    const is = (scenario: ScenarioId, overrides: Partial<Prediction> = {}) => likelyFault(prediction(getScenario(scenario).sensorId, overrides), westlake);
    expect(is('refrigeration-loss')).toBe('refrigeration-loss');
    expect(is('chiller-degradation')).toBe('chiller-degradation');
    expect(is('hvac-zone-overheat')).toBe('hvac-zone-temp');
    expect(is('water-leak')).toBe('water-leak');
    expect(is('electrical-overload')).toBe('electrical-overload');
    expect(is('electrical-overload', { kind: 'drifting-down' })).toBe('power-loss');
    expect(is('gas-leak')).toBe('gas-leak');
    expect(is('elevator-entrapment')).toBe('elevator-fault');
  });

  it('every kind of point gives a well-formed estimate', () => {
    for (const s of SCENARIOS) {
      if (s.id === 'sensor-offline' || s.id === 'fire-alarm') continue; // status points get no early warning
      const e = estimatePredictionCost(prediction(s.sensorId, { residual: 3 }), { book, building: westlake, now: NOW });
      wellFormed(e);
      expect(e.ifIgnored!.high, s.id).toBeGreaterThan(0);
    }
  });
});

describe('(c) a what-if scenario against its baseline', () => {
  const run = (changes: Parameters<typeof runWhatIf>[0]['changes']) => runWhatIf({ building: westlake, weather: null, nowMs: NOW, hours: 48, changes });

  it('no changes: no difference, and the runs are still priced', () => {
    const e = estimateWhatIfCost(run(undefined), { book, building: westlake });
    expect(e.lines).toEqual([]);
    expect(e.money).toMatchObject({ low: 0, expected: 0, high: 0 });
    ordered(e.baselineCost);
    expect(e.baselineCost!.expected).toBeGreaterThan(0);
    expect(e.scenarioCost).toEqual(e.baselineCost);
    expect(e.mark).toBe('generated'); // both runs are modelled
  });

  it('prices the energy, demand and gas deltas with the tariff table', () => {
    const r = run({ weather: 'cold-snap' });
    const e = estimateWhatIfCost(r, { book, building: westlake });
    wellFormed(e);
    const d = r.comparison.delta;
    const gas = e.lines.find((l) => l.id === 'gas')!;
    expect(gas.quantity.expected).toBeCloseTo(d.gasTherms, 6);
    expect(gas.amount.expected).toBeCloseTo(d.gasTherms * book.rates['tariff.gas'].value, 6);
    const electricity = e.lines.find((l) => l.id === 'electricity')!;
    expect(electricity.amount.expected).toBeCloseTo(d.electricityKwh * book.rates['tariff.electricity.energy'].value, 6);
    if (d.peakKw > 0) {
      const demand = e.lines.find((l) => l.id === 'demand')!;
      expect(demand.amount.high).toBeCloseTo(d.peakKw * book.rates['tariff.electricity.demand'].high, 6);
      expect(demand.amount.low).toBe(0);
    }
    expect(e.money.expected).toBeGreaterThan(0); // a cold snap costs more
    expect(e.scenarioCost!.expected).toBeGreaterThan(e.baselineCost!.expected);
  });

  it('adds the business impact of unmet heating', () => {
    const r = run({ weather: 'cold-snap', boilersOut: 4 });
    expect(r.comparison.scenario.unmetHeating.hours).toBeGreaterThan(0);
    const e = estimateWhatIfCost(r, { book, building: westlake });
    wellFormed(e);
    const unmet = e.lines.filter((l) => l.group === 'business');
    expect(unmet.length).toBeGreaterThan(0);
    for (const l of unmet) {
      expect(l.id).toMatch(/^unmet-heating-/);
      expect(l.factors.map((f) => f.key)).toEqual(['impact.plant.share']);
      expect(l.amount.expected).toBeGreaterThan(0);
    }
    // Without the building the impact is left out, and said so.
    const blind = estimateWhatIfCost(r, { book, building: null });
    expect(blind.lines.filter((l) => l.group === 'business')).toEqual([]);
    expect(blind.notes.join(' ')).toMatch(/impact of unmet load is not estimated/);
  });

  it('a saving is a negative figure; a lower peak earns no demand saving', () => {
    const r = run({ occupancyPct: { hotel: 50, homes: 50, shops: 50 } });
    expect(r.comparison.delta.electricityKwh).toBeLessThan(0);
    expect(r.comparison.delta.peakKw).toBeLessThan(0);
    const e = estimateWhatIfCost(r, { book, building: westlake });
    ordered(e.money);
    const electricity = e.lines.find((l) => l.id === 'electricity')!;
    expect(electricity.amount.high).toBeLessThan(0);
    expect(electricity.amount.low).toBeLessThanOrEqual(electricity.amount.expected);
    expect(electricity.amount.low).toBeCloseTo(r.comparison.delta.electricityKwh * book.rates['tariff.electricity.energy'].high, 6);
    expect(e.lines.find((l) => l.id === 'demand')).toBeUndefined();
    expect(e.notes.join(' ')).toMatch(/no demand saving is counted/);
  });

  it('leaves the what-if module’s own dollars exactly as they were', () => {
    // The ad-hoc prices and the result they produce are untouched; the tariff table is a second path.
    expect(WHATIF_ASSUMPTIONS.electricityUsdPerKwh.value).toBe(0.11);
    expect(WHATIF_ASSUMPTIONS.gasUsdPerTherm.value).toBe(1.3);
    const r = run({ weather: 'cold-snap' });
    const s = r.comparison.scenario;
    expect(s.costUsd).toBeCloseTo(s.electricityKwh * 0.11 + s.gasTherms * 1.3, 6);
    expect(r.comparison.delta.costUsd).toBeCloseTo(r.comparison.scenario.costUsd - r.comparison.baseline.costUsd, 6);
    expect(r.assumptionsUsed.find((a) => a.key === 'electricityUsdPerKwh')?.value).toBe(0.11);
  });
});

describe('incident estimate (platform Incident contract)', () => {
  it('sums the member alerts and counts labour once', () => {
    const leak = scenarioAlert('water-leak');
    const gas = scenarioAlert('gas-leak');
    const ctx = { book, building: westlake, alerts: [leak, gas], now: NOW };
    const e = estimateIncidentCost({ alertIds: [leak.id, gas.id], buildingId: westlake.id }, ctx);
    wellFormed(e);
    expect(e.kind).toBe('incident');
    const one = (a: Alert) => estimateFaultCost(a, { book, building: westlake, now: NOW });
    const [a, b] = [one(leak), one(gas)];
    const labour = (x: CostEstimate) => x.lines.find((l) => l.group === 'labour')!.amount.expected;
    expect(e.lines.filter((l) => l.group === 'labour')).toHaveLength(1);
    expect(e.money.expected).toBeCloseTo(a.money.expected + b.money.expected - Math.min(labour(a), labour(b)), 6);
    expect(e.perHour!.expected).toBeCloseTo(a.perHour!.expected + b.perHour!.expected, 6);
    expect(MoneySchema.safeParse(e.money).success).toBe(true); // storable as Incident.costEstimate
  });

  it('an alert that cannot be found is skipped and named', () => {
    const leak = scenarioAlert('water-leak');
    const e = estimateIncidentCost({ alertIds: [leak.id, 'gone'] }, { book, building: westlake, alerts: [leak], now: NOW });
    expect(e.notes.join(' ')).toMatch(/1 alert of this incident could not be found/);
    const none = estimateIncidentCost({ alertIds: ['gone'] }, { book, building: westlake, alerts: [], now: NOW });
    expect(none.money).toMatchObject({ low: 0, expected: 0, high: 0 });
    expect(none.lines).toEqual([]);
  });
});

describe('baseline and (d) the period summary', () => {
  const plant = buildPlant(westlake);
  const annual = typicalYear(plant);
  const validation = compareWithReported(annual, plant, { year: 2025, electricityKwh: 4456359, gasTherms: 159582, floorAreaSqFt: 688000 });

  it('expected-versus-actual energy is a pro-rata share of the modelled and reported years', () => {
    const b = energyBaseline({ validation, days: 30, book });
    const share = 30 / 365;
    expect(b.actual.electricityKwh).toBeCloseTo(4456359 * share, 3);
    expect(b.actual.gasTherms).toBeCloseTo(159582 * share, 3);
    expect(b.expected.electricityKwh).toBeCloseTo(validation.electricityKwh.model * share, 3);
    const e = book.rates['tariff.electricity.energy'].value;
    const g = book.rates['tariff.gas'].value;
    expect(b.actual.cost!.expected).toBeCloseTo(4456359 * share * e + 159582 * share * g, 3);
    expect(b.difference!.expected).toBeCloseTo(b.actual.cost!.expected - b.expected.cost!.expected, 3);
    ordered(b.difference!);
    expect(b.mark).toBe('generated');
    // The reported side is real, the modelled side generated.
    expect(b.actual.lines.every((l) => l.quantity.origin === 'real')).toBe(true);
    expect(b.expected.lines.every((l) => l.quantity.origin === 'generated')).toBe(true);
    expect(b.method).toMatch(/30 \/ 365/);
    expect(b.limits.join(' ')).toMatch(/not metered savings/);
    // Twice the period, twice the energy.
    expect(energyBaseline({ validation, days: 60, book }).actual.cost!.expected).toBeCloseTo(2 * b.actual.cost!.expected, 3);
  });

  it('without a reported year the actual side and the difference are absent', () => {
    const none = compareWithReported(annual, plant, null);
    const b = energyBaseline({ validation: none, days: 30, book });
    expect(b.actual.cost).toBeNull();
    expect(b.difference).toBeNull();
    expect(b.expected.cost!.expected).toBeGreaterThan(0);
  });

  it('summary: fault cost is the sum of the faults; avoided cost comes only from faults that ended', () => {
    const leak = scenarioAlert('water-leak');
    const power = scenarioAlert('power-loss');
    const started = new Date(power.startedAt).getTime();
    const cleared: Alert = { ...power, condition: 'cleared', clearedAt: new Date(started + HOUR).toISOString(), workflow: 'resolved', currentValue: 10 };
    const old: Alert = { ...cleared, id: 'old', startedAt: new Date(NOW - 90 * 24 * HOUR).toISOString(), clearedAt: new Date(NOW - 89 * 24 * HOUR).toISOString() };
    const args = { buildingId: westlake.id, building: westlake, book, now: NOW, days: 30, validation };

    const s = summariseCosts({ ...args, alerts: [leak, cleared, old] });
    const one = (a: Alert) => estimateFaultCost(a, { book, building: westlake, now: NOW });
    expect(s.faults.count).toBe(2); // the 90-day-old fault is outside the period
    expect(s.faults.active).toBe(1);
    expect(s.faults.money.expected).toBeCloseTo(one(leak).money.expected + one(cleared).money.expected, 6);
    expect(s.faults.perDay.expected).toBeCloseTo(one(leak).perDay!.expected, 6);
    ordered(s.faults.money);
    ordered(s.avoided.money);
    expect(s.avoided.count).toBe(1);
    expect(s.avoided.money.expected).toBeGreaterThan(0);
    expect(s.avoided.method).toMatch(/^Estimate:/);
    expect(s.faults.items.map((i) => i.alertId).sort()).toEqual([leak.id, cleared.id].sort());
    // A wider period takes the old fault in.
    expect(summariseCosts({ ...args, alerts: [leak, cleared, old], days: 120 }).faults.count).toBe(3);

    // Avoided: what 12 more hours without power would have added (downtime only, no labour).
    const downtime = (hours: number) => one({ ...power, startedAt: new Date(NOW - hours * HOUR).toISOString() }).lines.find((l) => l.id === 'downtime')!.amount.expected;
    expect(s.avoided.money.expected).toBeCloseTo(downtime(13) - downtime(1), 4);

    // Nothing ended: nothing avoided.
    const open = summariseCosts({ ...args, alerts: [leak] });
    expect(open.avoided).toMatchObject({ count: 0, money: { low: 0, expected: 0, high: 0 } });
    // Nothing at all: zeros, still a valid summary.
    const empty = summariseCosts({ ...args, alerts: [], validation: null });
    expect(empty.faults).toMatchObject({ count: 0, active: 0 });
    expect(empty.faults.money).toMatchObject({ low: 0, expected: 0, high: 0 });
    expect(empty.energy).toBeNull();
  });

  it('summary: energy, emissions, and upside that is listed but never totalled', () => {
    const s = summariseCosts({ buildingId: westlake.id, building: westlake, alerts: [], book, now: NOW, days: 30, validation });
    expect(s.energy!.difference).not.toBeNull();
    const t = s.emissions.actualTonnes!;
    const share = 30 / 365;
    expect(t.expected).toBeCloseTo((4456359 * share * 0.02 + 159582 * share * 5.3) / 1000, 4);
    expect(t.low).toBeLessThanOrEqual(t.expected);
    expect(t.expected).toBeLessThanOrEqual(t.high);
    expect(s.emissions.carbonCost).toBeNull();
    expect(s.emissions.note).toMatch(/not included/);
    expect(s.upside.map((u) => u.id)).toEqual(['insurance', 'credits', 'compliance']);
    for (const u of s.upside) expect(Object.keys(u).sort()).toEqual(['detail', 'id', 'label']); // no dollar field
    expect(s.mark).toBe('generated');
    expect(s.assumptionsUsed.map((r) => r.key)).toEqual(expect.arrayContaining(['tariff.electricity.energy', 'tariff.gas', 'emissions.gas']));

    // A configured carbon price is listed, as its own figure.
    const priced = buildCostBook({
      tenantId: 'tenant-demo',
      tariffs: defaultTariffs().map((x) => (x.kind === 'carbon' ? { ...x, rate: 50, structure: { ...x.structure, low: 40, high: 80 }, origin: 'configured' as const } : x)),
    });
    const p = summariseCosts({ buildingId: westlake.id, building: westlake, alerts: [], book: priced, now: NOW, days: 30, validation });
    expect(p.emissions.carbonCost!.expected).toBeCloseTo(t.expected * 50, 4);
    expect(p.emissions.note).toMatch(/not included in any total/);
  });
});

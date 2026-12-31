/**
 * Early warnings — the arithmetic: robust trend, expected value and band,
 * time-to-limit, wording.
 */
import { describe, expect, it } from 'vitest';
import { createExpectedSampler, createTelemetrySampler } from '@/data/telemetry';
import {
  EXPECTED,
  PREDICT,
  bandFloor,
  detectSensor,
  etaText,
  fitTrend,
  formatHours,
  formatHoursRange,
  formatRate,
  historyExpected,
  hoursToLimit,
  isPredictable,
  median,
  profileExpected,
  quantile,
  robustSpread,
  type ExpectedModel,
} from '@/lib/predict';
import { STEP_MS, WINDOW_SAMPLES } from '@/lib/monitoring/series';
import { SensorType } from '@/types';
import { DAY0, HOUR, findSensor, westlake } from './helpers';

/** Deterministic pseudo-random numbers (mulberry32) and a normal draw. */
function rng(seed: number) {
  let s = seed >>> 0;
  const uniform = () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  return { uniform, normal: () => Math.sqrt(-2 * Math.log(1 - uniform())) * Math.cos(2 * Math.PI * uniform()) };
}

describe('robust trend', () => {
  it('median, quantile and robust spread', () => {
    expect(median([3, 1, 2])).toBe(2);
    expect(median([4, 1, 2, 3])).toBe(2.5);
    expect(Number.isNaN(median([]))).toBe(true);
    expect(quantile([0, 10, 20, 30, 40], 0.25)).toBe(10);
    expect(quantile([0, 10], 0.5)).toBe(5);
    // 1.4826 × MAD: for 1…9 the MAD is 2.
    expect(robustSpread([1, 2, 3, 4, 5, 6, 7, 8, 9])).toBeCloseTo(2.9652, 4);
  });

  it('Theil–Sen recovers an exact line: slope, value at the end, and a maximal Mann–Kendall score', () => {
    const xs = Array.from({ length: 12 }, (_, i) => i / 12 - 11 / 12); // hours, ending at 0
    const fit = fitTrend(xs, xs.map((x) => 5 + 0.35 * x))!;
    expect(fit.slope).toBeCloseTo(0.35, 10);
    expect(fit.slopeLow).toBeCloseTo(0.35, 10);
    expect(fit.slopeHigh).toBeCloseTo(0.35, 10);
    expect(fit.valueAtEnd).toBeCloseTo(5, 10);
    expect(fit.monotone).toBe(1);
    // S = n(n−1)/2 = 66, var = n(n−1)(2n+5)/18 = 212.67 → z = 65 / 14.58
    expect(fit.z).toBeCloseTo(65 / Math.sqrt((12 * 11 * 29) / 18), 10);
  });

  it('is not dragged by outliers the way a least-squares line is', () => {
    const xs = Array.from({ length: 21 }, (_, i) => i);
    const ys = xs.map((x) => 2 * x);
    ys[5] = 500;
    ys[17] = -300;
    const fit = fitTrend(xs, ys)!;
    expect(fit.slope).toBeCloseTo(2, 6);
    expect(fit.monotone).toBe(0);
  });

  it('falling data gives a negative slope and z; flat data gives zero', () => {
    const xs = [0, 1, 2, 3, 4, 5];
    const down = fitTrend(xs, [9, 7, 6, 4, 3, 1])!;
    expect(down.slope).toBeLessThan(0);
    expect(down.z).toBeLessThan(-2.5);
    expect(down.monotone).toBe(-1);
    const flat = fitTrend(xs, [4, 4, 4, 4, 4, 4])!;
    expect(flat.slope).toBe(0);
    expect(flat.z).toBe(0);
    expect(flat.monotone).toBe(0);
  });

  it('needs three samples', () => {
    expect(fitTrend([0, 1], [1, 2])).toBeNull();
  });

  it('pure noise rarely passes the trend test (z ≥ 3 in well under 1 % of windows)', () => {
    const r = rng(7);
    let passed = 0;
    const trials = 2000;
    for (let t = 0; t < trials; t++) {
      const xs = Array.from({ length: 13 }, (_, i) => i);
      if (fitTrend(xs, xs.map(() => r.normal()))!.z >= PREDICT.minZ) passed++;
    }
    expect(passed / trials).toBeLessThan(0.01);
  });
});

describe('expected value of a generated sensor', () => {
  const chilled = findSensor(westlake, 'w22-htl-f119-hvac-1').sensor;

  it('is the fault-free profile without noise: for the noise-free chilled water point it IS the healthy reading', () => {
    const expected = createExpectedSampler(chilled.id, chilled.type, chilled);
    const healthy = createTelemetrySampler(chilled.id, chilled.type, chilled);
    for (let t = DAY0; t < DAY0 + 24 * HOUR; t += 17 * 60_000) {
      expect(expected.expected(t)).toBe(healthy(t));
      expect(expected.low(t)).toBe(healthy(t));
      expect(expected.high(t)).toBe(healthy(t));
    }
  });

  it('ignores a simulated fault on the sensor', () => {
    const at = profileExpected(chilled, DAY0, STEP_MS);
    const faulty = createTelemetrySampler(chilled.id, chilled.type, chilled, { 'chiller-degradation': { startedAt: DAY0 } });
    const t = DAY0 + 6 * HOUR;
    expect(faulty(t)! - at.at((6 * HOUR) / STEP_MS)!.expected).toBeCloseTo(0.35 * 6, 1);
  });

  it('sits in the middle of the noise: the mean healthy reading of a noisy point approaches it', () => {
    const panel = findSensor(westlake, 'w22-rtl-f201-elec-1').sensor;
    const expected = createExpectedSampler(panel.id, panel.type, panel);
    const healthy = createTelemetrySampler(panel.id, panel.type, panel);
    let sum = 0;
    let n = 0;
    for (let t = DAY0; t < DAY0 + 7 * 24 * HOUR; t += STEP_MS) {
      sum += healthy(t)! - expected.expected(t);
      n++;
    }
    // Noise is ± 4 % of the 150 kW rating (± 6 kW); its mean over a week is ~0.
    expect(Math.abs(sum / n)).toBeLessThan(0.2);
  });

  it('band = the reach of the healthy noise, never narrower than 2 % of the instrument range', () => {
    // Chilled water has no noise: the band is the floor, 2 % of 38…50 °F = ± 0.24 °F.
    expect(bandFloor(chilled)).toBeCloseTo(0.24, 10);
    const c = profileExpected(chilled, DAY0, STEP_MS).at(10)!;
    expect(c.high - c.expected).toBeCloseTo(0.24, 10);
    expect(c.expected - c.low).toBeCloseTo(0.24, 10);
    // A zone temperature carries ± 1.5 °F of noise: wider than its floor (2 % of 25 °F = 0.5).
    const zone = findSensor(westlake, 'w22-htl-f102-hvac-1').sensor;
    const z = profileExpected(zone, DAY0, STEP_MS).at(10)!;
    expect(z.high - z.expected).toBeCloseTo(1.5, 6);
    expect(z.expected - z.low).toBeCloseTo(1.5, 6);
    // A panel: ± 4 % of its 150 kW rating.
    const panel = findSensor(westlake, 'w22-rtl-f201-elec-1').sensor;
    const p = profileExpected(panel, DAY0, STEP_MS).at(10)!;
    expect(p.high - p.expected).toBeCloseTo(6, 1);
  });

  it('the new sampler does not change what the existing sampler returns', () => {
    // Same call, before and after creating expected samplers: byte-identical values.
    const zone = findSensor(westlake, 'w22-htl-f102-hvac-1').sensor;
    const before = Array.from({ length: 50 }, (_, i) => createTelemetrySampler(zone.id, zone.type, zone)(DAY0 + i * STEP_MS));
    createExpectedSampler(zone.id, zone.type, zone).expected(DAY0);
    const after = Array.from({ length: 50 }, (_, i) => createTelemetrySampler(zone.id, zone.type, zone)(DAY0 + i * STEP_MS));
    expect(after).toEqual(before);
    // Pinned: the first healthy samples of this point (values from before this feature).
    expect(before.slice(0, 4)).toEqual([68.1, 68.4, 67.5, 68.9]);
  });
});

describe('expected value of a real sensor (from its own history)', () => {
  const range = { min: 60, max: 85 };
  const daily = (i: number) => 70 + 3 * Math.sin((2 * Math.PI * i) / EXPECTED.daySteps);

  function series(fn: (i: number) => number, from = 0): Float64Array {
    const v = new Float64Array(WINDOW_SAMPLES).fill(NaN);
    for (let i = from; i < WINDOW_SAMPLES; i++) v[i] = fn(i);
    return v;
  }

  it('with a day of history: the median of the same time of day yesterday (± 30 min)', () => {
    const r = rng(3);
    const values = series((i) => daily(i) + 0.3 * r.normal());
    const model = historyExpected(values, WINDOW_SAMPLES, range)!;
    expect(model.basis).toBe('history');
    expect(model.detail).toMatch(/same time yesterday/);
    const last = WINDOW_SAMPLES - 1;
    const e = model.at(last)!;
    // The daily pattern repeats, so yesterday's median is today's normal value (noise averages out over 13 samples).
    expect(Math.abs(e.expected - daily(last))).toBeLessThan(0.35);
    // Band: 3 robust standard deviations of the day-to-day difference (noise 0.3 → roughly 0.9…1.4).
    const half = (e.high - e.low) / 2;
    expect(half).toBeGreaterThan(0.7);
    expect(half).toBeLessThan(1.6);
    expect(e.high - e.expected).toBeCloseTo(e.expected - e.low, 10);
  });

  it('a spike yesterday does not move the expected value (median, not mean)', () => {
    const values = series(daily);
    const last = WINDOW_SAMPLES - 1;
    values[last - EXPECTED.daySteps] = 500;
    values[last - EXPECTED.daySteps + 2] = -200;
    expect(Math.abs(historyExpected(values, WINDOW_SAMPLES, range)!.at(last)!.expected - daily(last))).toBeLessThan(0.2);
  });

  it('the future is expected to follow the same daily shape, never taken from the newest samples', () => {
    const values = series(daily);
    const last = WINDOW_SAMPLES - 1;
    // The newest three hours drift away: they must not leak into what is expected ahead.
    for (let k = 0; k < EXPECTED.recentSteps; k++) values[last - k] += 10;
    const model = historyExpected(values, WINDOW_SAMPLES, range)!;
    for (const ahead of [1, 12, 100, 270, 288, 400]) {
      expect(model.at(last + ahead)!.expected).toBeCloseTo(daily(last + ahead), 1);
    }
  });

  it('with less than a day of history: the median of the earlier readings, and a band from their spread', () => {
    const r = rng(11);
    const start = WINDOW_SAMPLES - 100; // about 8 h of readings
    const values = series(() => 72 + 0.2 * r.normal(), start);
    const model = historyExpected(values, WINDOW_SAMPLES, range)!;
    expect(model.detail).toMatch(/recent readings/);
    const e = model.at(WINDOW_SAMPLES - 1)!;
    expect(e.expected).toBeCloseTo(72, 0);
    expect((e.high - e.low) / 2).toBeGreaterThanOrEqual(bandFloor(range));
    expect(model.at(WINDOW_SAMPLES + 50)).toEqual(e);
  });

  it('the band never collapses: a perfectly steady sensor still gets 2 % of its range', () => {
    const model = historyExpected(series(() => 72), WINDOW_SAMPLES, range)!;
    const e = model.at(WINDOW_SAMPLES - 1)!;
    expect(e.high - e.expected).toBeCloseTo(0.5, 10);
  });

  it('too little history → no expected value at all', () => {
    // Only the newest three hours exist: nothing earlier to compare them with.
    expect(historyExpected(series(() => 72, WINDOW_SAMPLES - EXPECTED.recentSteps), WINDOW_SAMPLES, range)).toBeNull();
    expect(historyExpected(new Float64Array(WINDOW_SAMPLES).fill(NaN), WINDOW_SAMPLES, range)).toBeNull();
  });
});

describe('time to limit', () => {
  const flat = (expected: number): ExpectedModel => ({ basis: 'profile', detail: '', at: () => ({ expected, low: expected - 1, high: expected + 1 }) });
  const high = { value: 48, direction: 'above' as const, label: 'High limit 48 °F' };

  it('flat expected value: (limit − now) / rate', () => {
    // 44 + 0.5 now, rising 0.35 /h → (48 − 44.5) / 0.35 = 10 h
    expect(hoursToLimit(flat(44), 0, 0.5, 0.35, high, STEP_MS, 48)).toBeCloseTo(10, 6);
  });

  it('a falling point against a low limit', () => {
    const low = { value: 62, direction: 'below' as const, label: 'Low limit 62 °F' };
    expect(hoursToLimit(flat(70), 0, -2, -1.5, low, STEP_MS, 48)).toBeCloseTo(4, 6);
  });

  it('follows the expected shape of the hours ahead: a daily rise brings the crossing forward', () => {
    // Expected climbs 0.1 per step (1.2 /h) on its own; the drift adds 0.35 /h.
    const rising: ExpectedModel = { basis: 'profile', detail: '', at: (i) => ({ expected: 44 + 0.1 * i, low: 0, high: 0 }) };
    expect(hoursToLimit(rising, 0, 0.5, 0.35, high, STEP_MS, 48)).toBeCloseTo(3.5 / 1.55, 6);
  });

  it('already at the limit → 0; never reached within the horizon → null', () => {
    expect(hoursToLimit(flat(44), 0, 4, 0.35, high, STEP_MS, 48)).toBe(0);
    expect(hoursToLimit(flat(44), 0, 0.5, 0.01, high, STEP_MS, 48)).toBeNull();
    expect(hoursToLimit(flat(44), 0, 0.5, -0.35, high, STEP_MS, 48)).toBeNull();
  });
});

describe('detection on one sensor', () => {
  const sensor = { ...findSensor(westlake, 'w22-htl-f119-hvac-1').sensor };
  const count = 200;
  const model: ExpectedModel = { basis: 'profile', detail: '', at: () => ({ expected: 44, low: 43.76, high: 44.24 }) };
  const run = (fn: (i: number) => number, extra: Partial<Parameters<typeof detectSensor>[0]> = {}) => {
    const values = new Float64Array(count);
    for (let i = 0; i < count; i++) values[i] = fn(i);
    return detectSensor({ sensor, values, count, start: DAY0, step: STEP_MS, now: DAY0 + (count - 1) * STEP_MS, model, ...extra });
  };
  /** Flat at 44, then rising `perHour` from sample `from`. */
  const drift = (from: number, perHour: number) => (i: number) => 44 + Math.max(0, i - from) * (perHour / 12);

  it('inside the band → nothing', () => {
    expect(run(() => 44.2)).toBeNull();
    expect(run(() => 43.8)).toBeNull();
  });

  it('a steady drift: kind, rate, time to the limit with a range around it, onset', () => {
    const f = run(drift(count - 1 - 24, 0.4))!; // 2 h of drift at 0.4 °F/h → 0.8 above expected
    expect(f.kind).toBe('drifting-up');
    expect(f.slopePerHour).toBeCloseTo(0.4, 6);
    expect(f.residual).toBeCloseTo(0.8, 6);
    expect(f.limit).toEqual({ value: 48, direction: 'above', label: 'High limit 48 °F' });
    // (48 − 44.8) / 0.4 = 8 h; range from the rate being 25 % faster or slower: 6.4 h … 10 h.
    expect(f.etaHours).toBeCloseTo(8, 1);
    expect(f.etaRangeHours![0]).toBeCloseTo(6.4, 1);
    expect(f.etaRangeHours![1]).toBeCloseTo(10, 1);
    // It began 2 h ago (found to within two samples).
    expect(Math.abs((DAY0 + (count - 1) * STEP_MS - f.startedAt) / HOUR - 2)).toBeLessThanOrEqual(1 / 6);
    expect(f.confidence).toBe('high');
  });

  it('time to limit is counted from "now", not from the last grid sample', () => {
    const fn = drift(count - 1 - 24, 0.4);
    const onGrid = run(fn)!;
    const later = run(fn, { now: DAY0 + (count - 1) * STEP_MS + 4 * 60_000 })!;
    expect(onGrid.etaHours! - later.etaHours!).toBeCloseTo(4 / 60, 6);
  });

  it('a drift downwards towards a low limit', () => {
    const zone = findSensor(westlake, 'w22-htl-f102-hvac-1').sensor; // limits 62 … 80 °F
    const zm: ExpectedModel = { basis: 'profile', detail: '', at: () => ({ expected: 70, low: 68.5, high: 71.5 }) };
    const values = new Float64Array(count);
    for (let i = 0; i < count; i++) values[i] = 70 - Math.max(0, i - (count - 1 - 18)) * (2 / 12);
    const f = detectSensor({ sensor: zone, values, count, start: DAY0, step: STEP_MS, now: DAY0 + (count - 1) * STEP_MS, model: zm })!;
    expect(f.kind).toBe('drifting-down');
    expect(f.slopePerHour).toBeCloseTo(-2, 6);
    expect(f.limit!.value).toBe(62);
    expect(f.etaHours).toBeCloseTo((67 - 62) / 2, 1);
  });

  it('persistence: one or two readings outside the band are not a warning', () => {
    const blip = (n: number) => (i: number) => (i > count - 1 - n ? 44 + (i - (count - 1 - n)) * 0.5 : 44);
    expect(run(blip(1))).toBeNull();
    expect(run(blip(2))).toBeNull();
    expect(run(blip(3))).not.toBeNull();
  });

  it('a step that then stays put is "off-expected" after 30 min — never a drift, never a time', () => {
    const step = (n: number) => (i: number) => (i > count - 1 - n ? 45.5 : 44);
    expect(run(step(5))).toBeNull();
    const f = run(step(PREDICT.offRun))!;
    expect(f.kind).toBe('off-expected');
    expect(f.slopePerHour).toBe(0);
    expect(f.etaHours).toBeUndefined();
    expect(f.limit!.value).toBe(48);
    expect(f.confidence).toBe('low');
    expect(run(step(20))!.confidence).toBe('medium');
  });

  it('a step with noise on top is not a drift', () => {
    // Noise fills the whole band (± 0.8). A step of 6 half-widths — the water-leak scenario's proportions —
    // can never pass for a drift; a step of only 3 half-widths can be mimicked by noise in rare windows.
    const noisy: ExpectedModel = { basis: 'profile', detail: '', at: () => ({ expected: 44, low: 43.2, high: 44.8 }) };
    const lowLimit = { ...sensor, alarm: { high: 60 } };
    const drifts = (step: number, trials: number) => {
      const r = rng(5);
      let drifting = 0;
      for (let trial = 0; trial < trials; trial++) {
        const n = 4 + (trial % 30);
        const f = run((i) => (i > count - 1 - n ? 44 + step : 44) + (r.uniform() - 0.5) * 1.6, { model: noisy, sensor: lowLimit });
        if (f && f.kind !== 'off-expected') drifting++;
      }
      return drifting;
    };
    expect(drifts(4.8, 20_000)).toBe(0);
    expect(drifts(2.4, 20_000)).toBeLessThan(10); // under 1 in 2000
  });

  it('a slow wobble around a small offset is not reported', () => {
    // Just outside the band, going nowhere: neither a trend nor far enough off.
    expect(run((i) => 44.3 + 0.02 * Math.sin(i))).toBeNull();
  });

  it('points at or past a limit, offline points and status points are left to the alert engine', () => {
    const fn = drift(count - 1 - 24, 0.4);
    expect(run((i) => fn(i) + 3.3)).toBeNull(); // 48.1 °F: past the 48 °F limit
    expect(run((i) => (i === count - 1 ? NaN : fn(i)))).toBeNull(); // no latest sample
    expect(run(fn, { live: NaN })).toBeNull(); // not reporting right now
    expect(run(fn, { live: 48.2 })).toBeNull(); // the live reading is past the limit
    expect(run(fn, { live: 44.9 })).not.toBeNull();
    expect(isPredictable({ type: SensorType.FIRE, unit: 'status' })).toBe(false);
    expect(isPredictable({ type: SensorType.ELEVATOR, unit: '%' })).toBe(false);
    expect(isPredictable({ type: SensorType.SECURITY, unit: 'events' })).toBe(false);
    expect(isPredictable({ type: SensorType.LIGHTING, unit: 'lux' })).toBe(false);
    expect(isPredictable({ type: SensorType.HVAC, unit: '°F' })).toBe(true);
    expect(isPredictable({ type: SensorType.ELECTRICAL, unit: 'kW' })).toBe(true);
  });

  it('a limit more than two days away is not given a time', () => {
    // 0.05 °F/h: 3.2 °F to go would take 64 h.
    const f = run(drift(count - 1 - 36 * 4, 0.05));
    expect(f?.etaHours).toBeUndefined();
  });
});

describe('wording', () => {
  it('hours as an operator says them', () => {
    expect(formatHours(0.02)).toBe('under 5 min');
    expect(formatHours(0.4)).toBe('25 min');
    expect(formatHours(1)).toBe('1 h');
    expect(formatHours(1.25)).toBe('1 h 15 min');
    expect(formatHours(7.8)).toBe('8 h');
    expect(formatHours(9.4)).toBe('9.5 h');
    expect(formatHours(11.4)).toBe('11 h');
    expect(formatHours(60)).toBe('2.5 d');
  });

  it('ranges share their unit; an open end says so', () => {
    expect(formatHoursRange([6.1, 10.8])).toBe('6–11 h');
    expect(formatHoursRange([0.3, 0.6])).toBe('20–35 min');
    expect(formatHoursRange([0.5, 2])).toBe('30 min – 2 h');
    expect(formatHoursRange([8, null])).toBe('8 h or more');
  });

  it('time-to-limit text and rates', () => {
    expect(etaText({ etaHours: 8.2, etaRangeHours: [6.1, 10.8] })).toBe('in about 8 h (6–11 h)');
    expect(etaText({ etaHours: 0.03, etaRangeHours: [0.02, 0.05] })).toBe('in under 5 min');
    expect(etaText({})).toBe('');
    expect(formatRate(0.3537, '°F')).toBe('0.35 °F/h');
    expect(formatRate(-18.2, '°F')).toBe('18 °F/h');
    expect(formatRate(2.26, 'kW')).toBe('2.3 kW/h');
  });
});

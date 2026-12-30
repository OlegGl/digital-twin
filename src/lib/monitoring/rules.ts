/**
 * Rule constants and the numeric helpers shared by the detection engine and
 * the alert texts. Pure.
 */
import { DAY_STEPS } from './series';
import type { Severity } from './types';

// ─── Rule constants (spec §3 — do not tune) ──────────────────────────────────

export const RULES = {
  zoneTemp: { defaultHigh: 80, defaultLow: 62, sustain: 6, criticalBeyond: 5, criticalSustain: 6 },
  refrigeration: { criticalSustain: 3, aboveBaseline: 2, trendSamples: 6, horizonHours: 2 },
  chiller: { aboveBaseline: 1, trendSamples: 72, minSlopePerHour: 0.2, horizonHours: 24, criticalSustain: 6 },
  waterLeak: { aboveBaseline: 3, sustain: 12, burstFraction: 0.9, burstSustain: 2 },
  overload: { warnFraction: 0.8, warnSustain: 6, criticalFraction: 0.95, criticalSustain: 2 },
  powerLoss: { deadFraction: 0.02, baselineFraction: 0.1, sustain: 2 },
  offline: { warnGapSteps: 3, fireCriticalGapSteps: 12 },
  fire: { alarmValue: 1 },
  elevator: { frozenSustain: 6, zeroSustain: 4, zeroBaseline: 15 },
  gas: { criticalFraction: 0.95, criticalSustain: 2, aboveBaseline: 2, warnSustain: 6 },
  /** Baseline: median of the samples from 24 h earlier ± 30 min. */
  baselineHalfWindowSteps: 6,
  baselineMinSamples: 3,
} as const;

/** Tolerance for threshold comparisons on values that went through decimal rounding. */
export const EPS = 1e-9;
export const SEVERITY_RANK: Record<Severity, number> = { info: 0, warning: 1, critical: 2 };

// ─── Numeric helpers ─────────────────────────────────────────────────────────

/**
 * Median of the valid samples from 24 h earlier ± 30 min; NaN when there are too few.
 * Samples flagged in `exclude` (they belong to a fault episode) are never used:
 * a fault must not become its own baseline.
 */
export function baselineAt(values: Float64Array, i: number, exclude?: Uint8Array): number {
  const centre = i - DAY_STEPS;
  const from = Math.max(0, centre - RULES.baselineHalfWindowSteps);
  const to = Math.min(values.length - 1, centre + RULES.baselineHalfWindowSteps);
  const window: number[] = [];
  for (let k = from; k <= to; k++) {
    if (!Number.isNaN(values[k]) && !(exclude && exclude[k])) window.push(values[k]);
  }
  if (window.length < RULES.baselineMinSamples) return NaN;
  window.sort((a, b) => a - b);
  const mid = window.length >> 1;
  return window.length % 2 ? window[mid] : (window[mid - 1] + window[mid]) / 2;
}

/** Memoise a per-sample function over the samples of one sensor. */
export function memoize(length: number, fn: (i: number) => number): (i: number) => number {
  const cache = new Float64Array(length);
  const known = new Uint8Array(length);
  return (i) => {
    if (i < 0 || i >= length) return fn(i);
    if (!known[i]) {
      cache[i] = fn(i);
      known[i] = 1;
    }
    return cache[i];
  };
}

export function memoBaseline(values: Float64Array, exclude?: Uint8Array): (i: number) => number {
  return memoize(values.length, (i) => baselineAt(values, i, exclude));
}

/**
 * Least-squares slope (units per hour) over samples [i − steps, i].
 * NaN when fewer than half of the samples are present.
 */
export function trendPerHour(values: Float64Array, i: number, steps: number, stepMs: number): number {
  const from = i - steps;
  if (from < 0) return NaN;
  let n = 0, sx = 0, sy = 0, sxx = 0, sxy = 0;
  for (let k = from; k <= i; k++) {
    const y = values[k];
    if (Number.isNaN(y)) continue;
    const x = k - from;
    n++; sx += x; sy += y; sxx += x * x; sxy += x * y;
  }
  if (n < Math.max(3, (steps + 1) / 2)) return NaN;
  const denom = n * sxx - sx * sx;
  if (denom === 0) return NaN;
  const perStep = (n * sxy - sx * sy) / denom;
  return (perStep * 3_600_000) / stepMs;
}

export interface RampFit {
  /** Slope of the rising part, units per hour. */
  slopePerHour: number;
  /** Fitted value at sample i. */
  valueNow: number;
}

/**
 * Fit "flat, then a straight ramp" to samples [i − steps, i] and return the
 * ramp. A plain least-squares line over a window that still contains part of
 * the flat, pre-fault period underestimates the rate of a fault that has just
 * begun; fitting the knee gives a usable time-to-limit from the first alert on.
 */
export function fitRamp(values: Float64Array, i: number, steps: number, stepMs: number, minRampSamples: number): RampFit | null {
  const from = Math.max(0, i - steps);
  const m = i - from; // x runs 0..m
  let best: RampFit | null = null;
  let bestSse = Infinity;
  for (let knee = 0; knee <= m - (minRampSamples - 1); knee++) {
    // y = c + s * max(0, x − knee)
    let n = 0, su = 0, sy = 0, suu = 0, suy = 0;
    for (let x = 0; x <= m; x++) {
      const y = values[from + x];
      if (Number.isNaN(y)) continue;
      const u = x > knee ? x - knee : 0;
      n++; su += u; sy += y; suu += u * u; suy += u * y;
    }
    const denom = n * suu - su * su;
    if (n < 3 || denom <= 0) continue;
    const s = (n * suy - su * sy) / denom;
    if (!(s > 0)) continue;
    const c = (sy - s * su) / n;
    let sse = 0;
    for (let x = 0; x <= m; x++) {
      const y = values[from + x];
      if (Number.isNaN(y)) continue;
      const r = y - c - s * (x > knee ? x - knee : 0);
      sse += r * r;
    }
    if (sse < bestSse) {
      bestSse = sse;
      best = { slopePerHour: (s * 3_600_000) / stepMs, valueNow: c + s * (m - knee) };
    }
  }
  return best;
}

/**
 * When will a rising point cross `limit`?
 *
 * The point is modelled as its normal daily pattern plus a fault that grows as
 * a straight ramp: the ramp is fitted (see `fitRamp`) to the *deviation from
 * baseline* over the last `steps` samples, then projected forward on top of
 * the normal pattern for the hours ahead (the samples from two days earlier,
 * which the fault has not touched). Falls back to a plain ramp on the raw
 * values when there is no baseline.
 *
 * @returns milliseconds from sample i to the crossing and the ramp rate, or null when the point is not rising.
 */
export function projectBreach(
  values: Float64Array,
  i: number,
  steps: number,
  stepMs: number,
  minRampSamples: number,
  limit: number,
  /** Baseline of a sample (defaults to the plain 24 h-earlier median); may be asked for samples past the end. */
  baseline: (k: number) => number = (k) => baselineAt(values, k),
): { aheadMs: number; slopePerHour: number } | null {
  const from = Math.max(0, i - steps);
  const deviation = new Float64Array(values.length).fill(NaN);
  let usable = 0;
  for (let k = from; k <= i; k++) {
    const b = baseline(k);
    if (!Number.isNaN(b) && !Number.isNaN(values[k])) {
      deviation[k] = values[k] - b;
      usable++;
    }
  }
  if (usable >= Math.max(3, (i - from + 1) / 2)) {
    const fit = fitRamp(deviation, i, steps, stepMs, minRampSamples);
    if (fit) {
      const perStep = (fit.slopePerHour * stepMs) / 3_600_000;
      let normal = NaN;
      let previous = NaN;
      for (let j = 0; j <= 2 * DAY_STEPS; j++) {
        // Normal value at sample i + j: the daily pattern from before the fault.
        const n = baseline(i + j);
        if (!Number.isNaN(n)) normal = n;
        if (Number.isNaN(normal)) break;
        const projected = normal + fit.valueNow + perStep * j;
        if (projected > limit) {
          // Interpolate inside the step for a smooth time.
          const fraction = j > 0 && !Number.isNaN(previous) && projected > previous ? (limit - previous) / (projected - previous) : 0;
          const aheadSteps = j > 0 ? j - 1 + Math.min(1, Math.max(0, fraction)) : 0;
          return { aheadMs: aheadSteps * stepMs, slopePerHour: fit.slopePerHour };
        }
        previous = projected;
      }
      if (!Number.isNaN(normal)) {
        const remaining = limit - (normal + fit.valueNow + perStep * 2 * DAY_STEPS);
        return { aheadMs: (2 * DAY_STEPS + Math.max(0, remaining) / perStep) * stepMs, slopePerHour: fit.slopePerHour };
      }
    }
  }
  const raw = fitRamp(values, i, steps, stepMs, minRampSamples);
  if (!raw) return null;
  return { aheadMs: Math.max(0, ((limit - raw.valueNow) / raw.slopePerHour) * 3_600_000), slopePerHour: raw.slopePerHour };
}

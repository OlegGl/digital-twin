/**
 * Robust trend statistics. Pure.
 *
 * Theil–Sen (the median of all pairwise slopes) gives a slope that a few odd
 * samples cannot drag around; Mann–Kendall says whether the samples really
 * move in one direction or only look like it.
 */

export function median(values: number[]): number {
  if (values.length === 0) return NaN;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = sorted.length >> 1;
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

/** Linear-interpolated quantile of an ascending array. */
export function quantile(sorted: number[], q: number): number {
  if (sorted.length === 0) return NaN;
  const pos = Math.min(1, Math.max(0, q)) * (sorted.length - 1);
  const lo = Math.floor(pos);
  const hi = Math.ceil(pos);
  return sorted[lo] + (sorted[hi] - sorted[lo]) * (pos - lo);
}

/** 1.4826 × the median absolute deviation: a robust stand-in for the standard deviation. */
export function robustSpread(values: number[]): number {
  if (values.length === 0) return NaN;
  const m = median(values);
  return 1.4826 * median(values.map((v) => Math.abs(v - m)));
}

export interface TrendFit {
  n: number;
  /** Theil–Sen slope, y per unit of x. */
  slope: number;
  /** Lower / upper quartile of the pairwise slopes. */
  slopeLow: number;
  slopeHigh: number;
  /** Fitted value at the last x (median of the samples carried along the slope). */
  valueAtEnd: number;
  /** Mann–Kendall z score (continuity-corrected); positive = rising. */
  z: number;
  /** Every sample is strictly above (`1`) / below (`-1`) the one before it, else `0`. */
  monotone: -1 | 0 | 1;
}

/** Fit a robust line through (xs[i], ys[i]); xs must be ascending. `null` with fewer than 3 samples. */
export function fitTrend(xs: number[], ys: number[]): TrendFit | null {
  const n = Math.min(xs.length, ys.length);
  if (n < 3) return null;
  const slopes: number[] = [];
  let s = 0;
  for (let i = 0; i < n - 1; i++) {
    for (let j = i + 1; j < n; j++) {
      const dx = xs[j] - xs[i];
      if (dx === 0) continue;
      const dy = ys[j] - ys[i];
      slopes.push(dy / dx);
      s += dy > 0 ? 1 : dy < 0 ? -1 : 0;
    }
  }
  if (slopes.length === 0) return null;
  slopes.sort((a, b) => a - b);
  const slope = quantile(slopes, 0.5);
  const xEnd = xs[n - 1];
  const carried: number[] = [];
  for (let i = 0; i < n; i++) carried.push(ys[i] + slope * (xEnd - xs[i]));
  const variance = (n * (n - 1) * (2 * n + 5)) / 18;
  const z = s === 0 ? 0 : (s - Math.sign(s)) / Math.sqrt(variance);
  let up = true;
  let down = true;
  for (let i = 1; i < n; i++) {
    if (!(ys[i] > ys[i - 1])) up = false;
    if (!(ys[i] < ys[i - 1])) down = false;
  }
  return {
    n,
    slope,
    slopeLow: quantile(slopes, 0.25),
    slopeHigh: quantile(slopes, 0.75),
    valueAtEnd: median(carried),
    z,
    monotone: up ? 1 : down ? -1 : 0,
  };
}

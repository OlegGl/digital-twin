/**
 * What a point is expected to read, and the band normal variation keeps it in. Pure.
 *
 * Two sources:
 *  - generated sensors: the fault-free profile of the generator itself
 *    (`createExpectedSampler`) — no simulated fault, no sample noise; the band
 *    is the range the healthy noise can reach, never narrower than 2 % of the
 *    instrument range;
 *  - real (ingested) sensors: the sensor's own history — the median of its
 *    readings at the same time of day one day earlier (± 30 min), or, when
 *    there is no such history yet, the median of its recent readings; the band
 *    is three robust standard deviations of how far it normally strays from that.
 */
import { createExpectedSampler } from '@/data/telemetry';
import type { SensorConfig } from '@/lib/buildingSchema';
import { median, robustSpread } from './trend';
import type { ExpectedBasis } from './types';

export interface ExpectedPoint {
  expected: number;
  low: number;
  high: number;
}

export interface ExpectedModel {
  basis: ExpectedBasis;
  /** Plain-language description of the source, for the origin mark. */
  detail: string;
  /** Expected value and band at grid sample `i` (may lie past the end of the window: the future). */
  at(i: number): ExpectedPoint | null;
}

export const EXPECTED = {
  /** The band is never narrower than this fraction of the instrument range on each side. */
  floorFraction: 0.02,
  /** Samples per day on the 5-minute grid. */
  daySteps: 288,
  /** History: median over the same time of day ± this many samples. */
  halfWindowSteps: 6,
  minWindowSamples: 3,
  /** History: the newest samples are what is being judged — they never shape the band or the fallback. */
  recentSteps: 36,
  /** History: how far back the fallback median looks beyond the recent samples (12 h). */
  fallbackSteps: 144,
  /** History: fewest samples a band or a fallback median may be built from (1 h). */
  minHistorySamples: 12,
  /** History: band half-width in robust standard deviations. */
  bandSigmas: 3,
} as const;

type SensorLike = Pick<SensorConfig, 'id' | 'type' | 'name' | 'min' | 'max' | 'role' | 'alarm'>;

/** Half-width the band always has, whatever the noise: 2 % of the instrument range. */
export function bandFloor(sensor: Pick<SensorConfig, 'min' | 'max'>): number {
  const span = Math.abs(sensor.max - sensor.min);
  return EXPECTED.floorFraction * (span > 0 ? span : Math.max(1, Math.abs(sensor.max)));
}

/** Expected value of a generated sensor at any timestamp (not tied to a grid). */
export function profileExpectedAt(sensor: SensorLike): (ts: number) => ExpectedPoint {
  const sampler = createExpectedSampler(sensor.id, sensor.type, sensor);
  const floor = bandFloor(sensor);
  return (ts) => {
    const expected = sampler.expected(ts);
    return {
      expected,
      low: Math.min(sampler.low(ts), expected - floor),
      high: Math.max(sampler.high(ts), expected + floor),
    };
  };
}

export const PROFILE_DETAIL = 'expected value is the generated fault-free profile of this point';

/** Expected model of a generated sensor on a sample grid. */
export function profileExpected(sensor: SensorLike, start: number, step: number): ExpectedModel {
  const at = profileExpectedAt(sensor);
  return { basis: 'profile', detail: PROFILE_DETAIL, at: (i) => at(start + i * step) };
}

/**
 * Expected model of a real sensor from its own samples (`NaN` = missing).
 * `null` when there is not enough history to say what is normal.
 */
export function historyExpected(values: Float64Array, count: number, sensor: Pick<SensorConfig, 'min' | 'max'>): ExpectedModel | null {
  const last = count - 1;
  const firstRecent = Math.max(0, last - EXPECTED.recentSteps + 1);
  const floor = bandFloor(sensor);

  const medianAround = (j: number): number => {
    const window: number[] = [];
    const from = Math.max(0, j - EXPECTED.halfWindowSteps);
    const to = Math.min(last, j + EXPECTED.halfWindowSteps);
    for (let k = from; k <= to; k++) if (!Number.isNaN(values[k])) window.push(values[k]);
    return window.length >= EXPECTED.minWindowSamples ? median(window) : NaN;
  };
  const cache = new Map<number, number>();
  /** Same time of day, one or more days earlier — never drawn from the samples under judgement. */
  const daily = (i: number): number => {
    const hit = cache.get(i);
    if (hit !== undefined) return hit;
    let j = i - EXPECTED.daySteps;
    if (i > last) while (j + EXPECTED.halfWindowSteps >= firstRecent) j -= EXPECTED.daySteps;
    const v = j < 0 ? NaN : medianAround(j);
    cache.set(i, v);
    return v;
  };

  // Daily shape, if yesterday covers most of the samples being judged.
  let covered = 0;
  for (let i = firstRecent; i <= last; i++) if (!Number.isNaN(daily(i))) covered++;
  if (covered >= 0.8 * (last - firstRecent + 1)) {
    const strays: number[] = [];
    for (let i = EXPECTED.daySteps; i < firstRecent; i++) {
      const e = daily(i);
      if (!Number.isNaN(e) && !Number.isNaN(values[i])) strays.push(values[i] - e);
    }
    if (strays.length >= EXPECTED.minHistorySamples) {
      const tol = Math.max(EXPECTED.bandSigmas * robustSpread(strays), floor);
      return {
        basis: 'history',
        detail: "expected value is this sensor's own reading at the same time yesterday",
        at: (i) => {
          const e = daily(i);
          return Number.isNaN(e) ? null : { expected: e, low: e - tol, high: e + tol };
        },
      };
    }
  }

  // Short history: the median of the readings before the ones being judged.
  const earlier: number[] = [];
  for (let i = Math.max(0, firstRecent - EXPECTED.fallbackSteps); i < firstRecent; i++) {
    if (!Number.isNaN(values[i])) earlier.push(values[i]);
  }
  if (earlier.length < EXPECTED.minHistorySamples) return null;
  const flat = median(earlier);
  const tol = Math.max(EXPECTED.bandSigmas * robustSpread(earlier), floor);
  const point = { expected: flat, low: flat - tol, high: flat + tol };
  return {
    basis: 'history',
    detail: "expected value is the median of this sensor's own recent readings (less than a day of history)",
    at: () => point,
  };
}

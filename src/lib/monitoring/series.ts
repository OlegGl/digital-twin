/**
 * The evaluation grid: every sensor of a building sampled on the 5-minute
 * wall-clock grid for the 48 h ending "now". Pure — no database, no clock.
 */
import { createTelemetrySampler } from '@/data/telemetry';
import { SensorType } from '@/types';
import type { BuildingConfig } from '@/lib/buildingSchema';
import type { SimulationState } from './types';

export const STEP_MS = 5 * 60_000;
export const WINDOW_MS = 48 * 3_600_000;
/** Number of samples in the window (both ends included). */
export const WINDOW_SAMPLES = WINDOW_MS / STEP_MS + 1; // 577
/** Samples per 24 h. */
export const DAY_STEPS = (24 * 3_600_000) / STEP_MS; // 288

export interface BuildingSeries {
  /** Timestamp (epoch ms) of sample 0. */
  start: number;
  /** Timestamp of the last sample — "now" floored to the grid. */
  end: number;
  step: number;
  count: number;
  /** Samples per sensor id; `NaN` marks a missing sample. */
  values: Map<string, Float64Array>;
  /** Sensors whose samples are real readings rather than synthetic. */
  realSensorIds: Set<string>;
  /**
   * The latest reading of each synthetic sensor at "now", when now is past the
   * last grid sample (`NaN` = the sensor is not reporting). It can end a fault
   * episode and is the current value — it never starts or sustains one, so
   * alert ids stay tied to the grid. Sensors on real readings have no entry:
   * their newest readings are already in the last grid bucket.
   */
  live?: { time: number; values: Map<string, number> };
  /**
   * For sensors on real readings: how long each bucket had gone without a
   * reading, and how long a silence makes this sensor offline.
   */
  reporting?: Map<string, RealReporting>;
}

export interface RealReporting {
  /**
   * Per grid sample: time (ms) from the last reading at or before the end of
   * that 5-minute bucket to the end of the bucket ("now" for the bucket still
   * open). `Infinity` before the first reading in the window.
   */
  gapMs: Float64Array;
  /** Silence that makes the sensor offline: 15 min, or two of its own intervals when it reports less often than that. */
  offlineAfterMs: number;
  /** The sensor's usual interval between readings (ms). */
  cadenceMs: number;
}

/** Floor a timestamp to the 5-minute grid. */
export function gridFloor(ts: number): number {
  return Math.floor(ts / STEP_MS) * STEP_MS;
}

/** One 5-minute bucket of a sensor's real readings. */
export interface RealBucket {
  /** Bucket start (epoch ms, on the grid). */
  time: number;
  /** Mean of the readings in the bucket. */
  avg: number;
  /** Largest reading in the bucket (used for FIRE points: a 30-second alarm is an alarm). */
  max: number;
  /** Timestamps of the first and last reading in the bucket (epoch ms). */
  first: number;
  last: number;
}

/** Real readings: sensor id → its non-empty buckets. */
export type RealReadings = Map<string, RealBucket[]>;

export const OFFLINE_AFTER_MS = 15 * 60_000;
/** A reading stands for up to 10 minutes after its own bucket. */
const CARRY_STEPS = 2;
const MAX_CARRY_STEPS = 11;

function median(sorted: number[]): number {
  const mid = sorted.length >> 1;
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

/** Grid samples and reporting gaps of one sensor from its real readings. */
function realSeries(
  buckets: RealBucket[],
  useMax: boolean,
  start: number,
  count: number,
  now: number,
): { data: Float64Array; reporting: RealReporting } {
  const data = new Float64Array(count).fill(NaN);
  const lastAt = new Float64Array(count).fill(NaN); // last reading inside each bucket
  const ordered = [...buckets].sort((a, b) => a.time - b.time);
  const times: number[] = [];
  for (const b of ordered) {
    const i = Math.round((b.time - start) / STEP_MS);
    const value = useMax ? b.max : b.avg;
    if (i < 0 || i >= count || !Number.isFinite(value)) continue;
    data[i] = value;
    lastAt[i] = Number.isFinite(b.last) ? b.last : b.time;
    times.push(Number.isFinite(b.first) ? b.first : b.time);
  }
  // Usual interval between readings (buckets hide anything faster than 5 min, which is fine).
  const intervals: number[] = [];
  for (let k = 1; k < times.length; k++) intervals.push(times[k] - times[k - 1]);
  intervals.sort((a, b) => a - b);
  const cadenceMs = intervals.length ? Math.max(STEP_MS, median(intervals)) : STEP_MS;
  const offlineAfterMs = cadenceMs >= OFFLINE_AFTER_MS ? 2 * cadenceMs : OFFLINE_AFTER_MS;
  // A reading is carried forward 10 minutes — or one of the sensor's own intervals when it reports less often.
  const carry = Math.min(MAX_CARRY_STEPS, Math.max(CARRY_STEPS, Math.ceil(cadenceMs / STEP_MS) - 1));

  const gapMs = new Float64Array(count);
  let last = NaN; // timestamp of the latest reading so far
  let lastIdx = -1;
  let lastValue = NaN;
  for (let i = 0; i < count; i++) {
    if (!Number.isNaN(data[i])) {
      last = lastAt[i];
      lastIdx = i;
      lastValue = data[i];
    } else if (lastIdx >= 0 && i - lastIdx <= carry) {
      data[i] = lastValue;
    }
    const bucketEnd = Math.min(start + (i + 1) * STEP_MS, now);
    gapMs[i] = Number.isNaN(last) ? Infinity : Math.max(0, bucketEnd - last);
  }
  return { data, reporting: { gapMs, offlineAfterMs, cadenceMs } };
}

/**
 * Build the series for every sensor of `building`.
 * A sensor with any real reading in the window uses only its real readings;
 * a sensor that has delivered real readings before (`knownReal`) but has none
 * in the window is silent — it does not fall back to synthetic data. Every
 * other sensor gets synthetic telemetry with the simulation overlay applied.
 */
export function buildSeries(
  building: BuildingConfig,
  now: number,
  simulation: SimulationState = {},
  real?: RealReadings,
  knownReal?: ReadonlySet<string>,
): BuildingSeries {
  const end = gridFloor(now);
  const start = end - WINDOW_MS;
  const count = WINDOW_SAMPLES;
  const values = new Map<string, Float64Array>();
  const realSensorIds = new Set<string>();
  const liveValues = new Map<string, number>();
  const reporting = new Map<string, RealReporting>();

  for (const floor of building.floors) {
    for (const sensor of floor.sensors) {
      const buckets = real?.get(sensor.id);
      if ((buckets && buckets.length > 0) || knownReal?.has(sensor.id)) {
        const r = realSeries(buckets ?? [], sensor.type === SensorType.FIRE, start, count, now);
        if (knownReal?.has(sensor.id) || r.reporting.gapMs.some((g) => g !== Infinity)) {
          values.set(sensor.id, r.data);
          reporting.set(sensor.id, r.reporting);
          realSensorIds.add(sensor.id);
          continue;
        }
      }
      const data = new Float64Array(count);
      const sample = createTelemetrySampler(sensor.id, sensor.type, sensor, simulation);
      for (let i = 0; i < count; i++) {
        const v = sample(start + i * STEP_MS);
        data[i] = v === null ? NaN : v;
      }
      values.set(sensor.id, data);
      if (now > end) {
        const v = sample(now);
        liveValues.set(sensor.id, v === null ? NaN : v);
      }
    }
  }

  return {
    start, end, step: STEP_MS, count, values, realSensorIds,
    ...(now > end ? { live: { time: now, values: liveValues } } : {}),
    ...(reporting.size > 0 ? { reporting } : {}),
  };
}

/**
 * Latest reading of every sensor: the live reading, else the newest of the
 * last three grid samples; `null` when the sensor is offline (the same value an
 * alert on that sensor carries as `currentValue`).
 */
export function latestValues(series: BuildingSeries): Record<string, number | null> {
  const out: Record<string, number | null> = {};
  for (const [id, grid] of series.values) {
    const live = series.live?.values.get(id);
    const reporting = series.reporting?.get(id);
    let value: number | null = null;
    if (live !== undefined && !Number.isNaN(live)) {
      value = live;
    } else if (!reporting || reporting.gapMs[series.count - 1] < reporting.offlineAfterMs) {
      for (let i = series.count - 1; i >= series.count - 3 && i >= 0; i--) {
        if (!Number.isNaN(grid[i])) {
          value = grid[i];
          break;
        }
      }
    }
    out[id] = value;
  }
  return out;
}

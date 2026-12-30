/**
 * The evaluation grid: every sensor of a building sampled on the 5-minute
 * wall-clock grid for the 48 h ending "now". Pure — no database, no clock.
 */
import { createTelemetrySampler } from '@/data/telemetry';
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
}

/** Floor a timestamp to the 5-minute grid. */
export function gridFloor(ts: number): number {
  return Math.floor(ts / STEP_MS) * STEP_MS;
}

/** Real readings on the grid: sensor id → (bucket start in epoch ms → value). */
export type RealReadings = Map<string, Map<number, number>>;

/**
 * Build the series for every sensor of `building`.
 * A sensor with any real reading in the window uses only its real readings
 * (gaps stay gaps); every other sensor gets synthetic telemetry with the
 * simulation overlay applied.
 */
export function buildSeries(
  building: BuildingConfig,
  now: number,
  simulation: SimulationState = {},
  real?: RealReadings,
): BuildingSeries {
  const end = gridFloor(now);
  const start = end - WINDOW_MS;
  const count = WINDOW_SAMPLES;
  const values = new Map<string, Float64Array>();
  const realSensorIds = new Set<string>();
  const liveValues = new Map<string, number>();

  for (const floor of building.floors) {
    for (const sensor of floor.sensors) {
      const data = new Float64Array(count);
      const readings = real?.get(sensor.id);
      if (readings && readings.size > 0) {
        data.fill(NaN);
        let any = false;
        for (const [ts, value] of readings) {
          const i = Math.round((ts - start) / STEP_MS);
          if (i >= 0 && i < count && Number.isFinite(value)) {
            data[i] = value;
            any = true;
          }
        }
        if (any) {
          values.set(sensor.id, data);
          realSensorIds.add(sensor.id);
          continue;
        }
      }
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
  };
}

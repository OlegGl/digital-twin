/**
 * Series provider: real readings from Postgres where a sensor has any in the
 * window, synthetic telemetry (with the simulation overlay) everywhere else.
 */
import { sql } from '@/lib/db';
import type { BuildingConfig } from '@/lib/buildingSchema';
import { STEP_MS, WINDOW_MS, buildSeries, gridFloor, type BuildingSeries, type RealReadings } from './series';
import type { SimulationState } from './types';

/**
 * Real readings of a building's sensors in 5-minute buckets for the 48 h
 * ending `now` — one query for the whole building. Any failure (the
 * `sensor_readings` table may not exist) means "no real data".
 */
export async function fetchRealReadings(building: BuildingConfig, now: number): Promise<RealReadings> {
  const readings: RealReadings = new Map();
  const ids = building.floors.flatMap((f) => f.sensors.map((s) => s.id));
  if (ids.length === 0) return readings;
  const end = gridFloor(now);
  const from = new Date(end - WINDOW_MS).toISOString();
  const to = new Date(end + STEP_MS).toISOString();
  try {
    const rows = await sql`
      SELECT r.sensor_id,
             floor(extract(epoch FROM r.time) / 300)::bigint AS bucket,
             avg(r.value)::float8 AS value
      FROM sensor_readings r
      WHERE r.sensor_id IN (SELECT jsonb_array_elements_text(${JSON.stringify(ids)}::jsonb))
        AND r.time >= ${from}::timestamptz
        AND r.time < ${to}::timestamptz
      GROUP BY 1, 2
    `;
    for (const r of rows) {
      const value = Number(r.value);
      if (!Number.isFinite(value)) continue;
      const id = r.sensor_id as string;
      let series = readings.get(id);
      if (!series) readings.set(id, (series = new Map()));
      series.set(Number(r.bucket) * STEP_MS, value);
    }
  } catch {
    return new Map();
  }
  return readings;
}

/** Every sensor's samples on the 5-minute grid for the 48 h ending `now`. */
export async function loadBuildingSeries(
  building: BuildingConfig,
  now: number,
  simulation: SimulationState = {},
): Promise<BuildingSeries> {
  const real = await fetchRealReadings(building, now);
  return buildSeries(building, now, simulation, real);
}

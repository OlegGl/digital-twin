/**
 * Series provider: real readings from Postgres where a sensor has any in the
 * window, synthetic telemetry (with the simulation overlay) everywhere else.
 * A sensor that has delivered real readings before is remembered, so that when
 * it goes silent for longer than the window it shows as offline instead of
 * quietly falling back to synthetic data.
 */
import { sql } from '@/lib/db';
import { currentTenantId } from '@/lib/auth/tenantContext';
import { ensurePlatformSchema } from '@/lib/platform/db';
import type { BuildingConfig } from '@/lib/buildingSchema';
import { STEP_MS, WINDOW_MS, buildSeries, gridFloor, type BuildingSeries, type RealReadings } from './series';
import type { SimulationState } from './types';

let tableReady: Promise<void> | null = null;
export function ensureRealSensorsTable(): Promise<void> {
  if (!tableReady) {
    tableReady = (async () => {
      await sql`
        CREATE TABLE IF NOT EXISTS real_sensors (
          sensor_id   TEXT PRIMARY KEY,
          building_id TEXT NOT NULL,
          first_seen  TIMESTAMPTZ NOT NULL DEFAULT now()
        )
      `;
    })().catch((err) => {
      tableReady = null;
      throw err;
    });
  }
  return tableReady;
}

/**
 * The table plus its `tenant_id` column (added by the platform schema): the
 * list of sensors on real readings is kept per tenant, filtered by the tenant
 * of the request being served.
 */
const ensureRealSensorsTenant = () => ensureRealSensorsTable().then(ensurePlatformSchema);

/**
 * Real readings of a building's sensors in 5-minute buckets for the 48 h
 * ending `now` — one query for the whole building. A missing
 * `sensor_readings` table means "no real data"; any other failure is thrown,
 * because an unanswered query says nothing about whether sensors reported.
 */
export async function fetchRealReadings(building: BuildingConfig, now: number): Promise<RealReadings> {
  const readings: RealReadings = new Map();
  const ids = building.floors.flatMap((f) => f.sensors.map((s) => s.id));
  if (ids.length === 0) return readings;
  const end = gridFloor(now);
  const from = new Date(end - WINDOW_MS).toISOString();
  const to = new Date(Math.max(now, end) + 1).toISOString();
  try {
    const rows = await sql`
      SELECT r.sensor_id,
             floor(extract(epoch FROM r.time) / 300)::bigint AS bucket,
             avg(r.value)::float8 AS avg,
             max(r.value)::float8 AS max,
             extract(epoch FROM min(r.time))::float8 * 1000 AS first,
             extract(epoch FROM max(r.time))::float8 * 1000 AS last
      FROM sensor_readings r
      WHERE r.sensor_id IN (SELECT jsonb_array_elements_text(${JSON.stringify(ids)}::jsonb))
        AND r.time >= ${from}::timestamptz
        AND r.time < ${to}::timestamptz
      GROUP BY 1, 2
    `;
    for (const r of rows) {
      const avg = Number(r.avg);
      if (!Number.isFinite(avg)) continue;
      const id = r.sensor_id as string;
      let buckets = readings.get(id);
      if (!buckets) readings.set(id, (buckets = []));
      buckets.push({ time: Number(r.bucket) * STEP_MS, avg, max: Number(r.max), first: Number(r.first), last: Number(r.last) });
    }
  } catch (err) {
    if (isMissingTable(err)) return new Map();
    throw err;
  }
  return readings;
}

/** Postgres "undefined_table": the readings hypertable has not been created yet. */
function isMissingTable(err: unknown): boolean {
  return typeof err === 'object' && err !== null && (err as { code?: unknown }).code === '42P01';
}

/** Whether a sensor has ever delivered real readings. Failures mean "not known". */
export async function isKnownRealSensor(sensorId: string): Promise<boolean> {
  try {
    await ensureRealSensorsTenant();
    const rows = await sql`SELECT 1 FROM real_sensors WHERE sensor_id = ${sensorId} AND tenant_id = ${currentTenantId()} LIMIT 1`;
    return rows.length > 0;
  } catch {
    return false;
  }
}

/** Sensors of the building that have delivered real readings at some point. Failures mean "none known". */
async function knownRealSensors(buildingId: string): Promise<Set<string>> {
  try {
    await ensureRealSensorsTenant();
    const rows = await sql`SELECT sensor_id FROM real_sensors WHERE building_id = ${buildingId} AND tenant_id = ${currentTenantId()}`;
    return new Set(rows.map((r) => r.sensor_id as string));
  } catch {
    return new Set();
  }
}

async function rememberRealSensors(buildingId: string, ids: string[]): Promise<void> {
  if (ids.length === 0) return;
  try {
    await ensureRealSensorsTenant();
    await sql`
      INSERT INTO real_sensors (sensor_id, building_id, tenant_id)
      SELECT x, ${buildingId}, ${currentTenantId()} FROM jsonb_array_elements_text(${JSON.stringify(ids)}::jsonb) AS x
      ON CONFLICT (sensor_id) DO NOTHING
    `;
  } catch (err) {
    console.error('monitoring: could not remember real sensors:', err);
  }
}

/** Every sensor's samples on the 5-minute grid for the 48 h ending `now`. */
export async function loadBuildingSeries(
  building: BuildingConfig,
  now: number,
  simulation: SimulationState = {},
): Promise<BuildingSeries> {
  const [readings, known] = await Promise.all([
    fetchRealReadings(building, now).catch((err: unknown) => ({ failed: err })),
    knownRealSensors(building.id),
  ]);
  let real: RealReadings;
  if (readings instanceof Map) {
    real = readings;
  } else {
    // Without an answer, sensors on real readings would all look silent (false
    // "offline" alerts, real alerts flipped to "cleared"): refuse to evaluate.
    // With no such sensors the building is synthetic anyway.
    if (known.size > 0) throw readings.failed;
    console.error('monitoring: real readings unavailable, using synthetic telemetry:', readings.failed);
    real = new Map();
  }
  // Written only when a sensor delivers real readings for the first time.
  const fresh = [...real.keys()].filter((id) => !known.has(id));
  if (fresh.length > 0) await rememberRealSensors(building.id, fresh);
  return buildSeries(building, now, simulation, real, known);
}

import { NextRequest, NextResponse } from 'next/server';
import { guarded, ownsBundledBuildings } from '@/lib/auth/route';
import { requestSimulation } from '@/lib/auth/simulation';
import { generateTelemetry, generateTelemetryBuckets } from '@/data/telemetry';
import { SensorType } from '@/types';
import { findSensorMetaById } from '@/lib/dbQueries';
import { findBundledSensor } from '@/lib/bundledBuildings';
import { isKnownRealSensor } from '@/lib/monitoring/seriesProvider';
import { sql } from '@/lib/db';

/** Most points one response may carry; longer ranges are served at a coarser interval. */
const MAX_POINTS = 5000;
const MAX_RANGE_MS = 366 * 24 * 3_600_000;
/** Points this wide or wider represent their interval instead of one instant. */
const BUCKET_FROM_MINUTES = 30;

export const GET = guarded('view', async (request: NextRequest) => {
  const params = request.nextUrl.searchParams;
  const sensorId = params.get('sensorId');
  const from = params.get('from');
  const to = params.get('to');

  if (!sensorId || !from || !to) {
    return NextResponse.json(
      { error: 'Missing required params: sensorId, from, to' },
      { status: 400 },
    );
  }
  const fromMs = new Date(from).getTime();
  const toMs = new Date(to).getTime();
  if (!Number.isFinite(fromMs) || !Number.isFinite(toMs)) {
    return NextResponse.json({ error: 'from and to must be valid dates (ISO 8601)' }, { status: 400 });
  }
  if (toMs < fromMs) {
    return NextResponse.json({ error: 'to must not be before from' }, { status: 400 });
  }
  if (toMs - fromMs > MAX_RANGE_MS) {
    return NextResponse.json({ error: 'Range too long: at most 366 days' }, { status: 400 });
  }
  const requested = Number(params.get('interval') ?? '15');
  if (params.get('interval') !== null && !(Number.isFinite(requested) && requested > 0)) {
    return NextResponse.json({ error: 'interval must be a positive number of minutes' }, { status: 400 });
  }
  // Never generate more than MAX_POINTS points: widen the interval instead.
  const interval = Math.max(requested, Math.ceil((toMs - fromMs) / 60_000 / (MAX_POINTS - 1)));
  const fromIso = new Date(fromMs).toISOString();
  const toIso = new Date(toMs).toISOString();

  // The database is the source of truth for sensors, but bundled demo
  // buildings must keep working when it is unreachable.
  let sensor: Awaited<ReturnType<typeof findSensorMetaById>>;
  try {
    sensor = await findSensorMetaById(sensorId);
  } catch (err) {
    console.error('GET /api/telemetry: sensor lookup failed, trying bundled buildings:', err);
    const bundled = ownsBundledBuildings() ? findBundledSensor(sensorId) : undefined;
    sensor = bundled
      ? { type: bundled.type, name: bundled.name, min: bundled.min, max: bundled.max, ...(bundled.role ? { role: bundled.role } : {}), ...(bundled.alarm ? { alarm: bundled.alarm } : {}) }
      : null;
  }
  if (!sensor) {
    return NextResponse.json({ error: 'Sensor not found' }, { status: 404 });
  }

  // Try real data first
  try {
    const realData = await fetchRealTelemetry(sensorId, fromIso, toIso);
    if (realData.length > 0) return NextResponse.json(realData);
    // A sensor that has reported before and is silent now has no data — never invented data.
    if (await isKnownRealSensor(sensorId)) return NextResponse.json([]);
  } catch (err) {
    if (await isKnownRealSensor(sensorId)) {
      console.error('GET /api/telemetry: readings query failed for a sensor on real readings:', err);
      return NextResponse.json({ error: 'Readings are temporarily unavailable' }, { status: 503 });
    }
    // Otherwise fall through to synthetic data (the hypertable may not exist yet).
  }

  // Fallback to synthetic telemetry: shaped by the sensor's range / rating, with
  // any running fault scenario (simulation cookie) applied on top.
  const { simulation } = await requestSimulation(request);
  // From 30-minute points up, each point stands for its whole interval (with
  // optional min / max / avg), so short excursions survive on long-range charts.
  const data = interval >= BUCKET_FROM_MINUTES
    ? generateTelemetryBuckets(sensorId, sensor.type as SensorType, fromIso, toIso, interval, sensor, simulation)
    : generateTelemetry(sensorId, sensor.type as SensorType, fromIso, toIso, interval, sensor, simulation);
  return NextResponse.json(data);
});

async function fetchRealTelemetry(
  sensorId: string,
  from: string,
  to: string,
): Promise<Array<{ timestamp: string; value: number; unit: string }>> {
  const fromDate = new Date(from);
  const toDate = new Date(to);
  const rangeMs = toDate.getTime() - fromDate.getTime();
  const rangeHours = rangeMs / (1000 * 60 * 60);

  // Raw readings for up to a day — unless there are more than one response may
  // carry; then the whole range is bucketed instead of cutting its start off.
  let dense = false;
  if (rangeHours <= 24) {
    const rows = await sql`
      SELECT time AS timestamp, value, unit
      FROM sensor_readings
      WHERE sensor_id = ${sensorId}
        AND time >= ${from}::timestamptz
        AND time <= ${to}::timestamptz
      ORDER BY time ASC
      LIMIT ${MAX_POINTS + 1}
    `;
    if (rows.length <= MAX_POINTS) {
      return rows.map((r) => ({
        timestamp: (r.timestamp as Date).toISOString(),
        value: r.value as number,
        unit: r.unit as string,
      }));
    }
    dense = true;
  }

  // Determine bucket size
  let bucketInterval: string;
  if (dense) {
    bucketInterval = `${Math.max(1, Math.ceil(rangeMs / 1000 / (MAX_POINTS - 1)))} seconds`;
  } else if (rangeHours <= 7 * 24) {
    bucketInterval = '15 minutes';
  } else if (rangeHours <= 30 * 24) {
    bucketInterval = '1 hour';
  } else {
    bucketInterval = '1 day';
  }

  const rows = await sql`
    SELECT
      time_bucket(${bucketInterval}::interval, time) AS timestamp,
      AVG(value) AS value,
      MIN(value) AS min,
      MAX(value) AS max,
      (array_agg(unit))[1] AS unit
    FROM sensor_readings
    WHERE sensor_id = ${sensorId}
      AND time >= ${from}::timestamptz
      AND time <= ${to}::timestamptz
    GROUP BY 1
    ORDER BY 1 ASC
  `;
  return rows.map((r) => ({
    timestamp: (r.timestamp as Date).toISOString(),
    value: r.value as number,
    unit: r.unit as string,
    min: r.min as number,
    max: r.max as number,
    avg: r.value as number,
  }));
}

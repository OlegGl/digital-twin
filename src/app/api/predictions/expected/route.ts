import { NextRequest, NextResponse } from 'next/server';
import { parseSimulation } from '@/lib/monitoring/scenarios';
import { monitoring } from '@/lib/monitoring/service';
import { SIM_COOKIE } from '@/lib/monitoring/types';
import { createPredictionService } from '@/lib/predict/service';

const predictions = createPredictionService(monitoring);
const MAX_RANGE_MS = 366 * 24 * 3_600_000;

/**
 * GET /api/predictions/expected?buildingId=ID&sensorId=ID&from=ISO&to=ISO&interval=minutes
 * → ExpectedSeriesResponse: the expected line and normal band of one sensor for
 * a chart, plus its early warning and the projected path to the limit when it has one.
 */
export async function GET(request: NextRequest) {
  const params = request.nextUrl.searchParams;
  const buildingId = params.get('buildingId');
  const sensorId = params.get('sensorId');
  const from = params.get('from');
  const to = params.get('to');
  if (!buildingId || !sensorId || !from || !to) {
    return NextResponse.json({ error: 'Missing required params: buildingId, sensorId, from, to' }, { status: 400 });
  }
  const fromMs = new Date(from).getTime();
  const toMs = new Date(to).getTime();
  if (!Number.isFinite(fromMs) || !Number.isFinite(toMs)) {
    return NextResponse.json({ error: 'from and to must be valid dates (ISO 8601)' }, { status: 400 });
  }
  if (toMs < fromMs) return NextResponse.json({ error: 'to must not be before from' }, { status: 400 });
  if (toMs - fromMs > MAX_RANGE_MS) return NextResponse.json({ error: 'Range too long: at most 366 days' }, { status: 400 });
  const interval = Number(params.get('interval') ?? '15');
  if (!(Number.isFinite(interval) && interval > 0)) {
    return NextResponse.json({ error: 'interval must be a positive number of minutes' }, { status: 400 });
  }
  const simulation = parseSimulation(request.cookies.get(SIM_COOKIE)?.value);
  try {
    const body = await predictions.getExpected(buildingId, sensorId, fromMs, toMs, interval * 60_000, simulation, Date.now());
    if (body === null) return NextResponse.json({ error: 'Building not found' }, { status: 404 });
    if (body === 'sensor-not-found') return NextResponse.json({ error: 'Sensor not found' }, { status: 404 });
    return NextResponse.json(body, { headers: { 'Cache-Control': 'no-store' } });
  } catch (err) {
    console.error('GET /api/predictions/expected failed:', err);
    return NextResponse.json({ error: 'Failed to compute the expected series' }, { status: 500 });
  }
}

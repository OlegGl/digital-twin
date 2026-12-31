import { NextRequest, NextResponse } from 'next/server';
import { parseSimulation } from '@/lib/monitoring/scenarios';
import { monitoring } from '@/lib/monitoring/service';
import { SIM_COOKIE } from '@/lib/monitoring/types';
import { createPredictionService } from '@/lib/predict/service';

const predictions = createPredictionService(monitoring);

/**
 * GET /api/predictions?buildingId=ID → PredictionsResponse
 *
 * Early warnings: points that are not in alarm but are moving away from what
 * they are expected to read. Advisory — nothing is recorded and no alert is
 * created or changed. The requester's simulated faults (`dt_sim` cookie) are
 * applied exactly as for /api/alerts.
 */
export async function GET(request: NextRequest) {
  const buildingId = request.nextUrl.searchParams.get('buildingId');
  if (!buildingId) {
    return NextResponse.json({ error: 'Missing required param: buildingId' }, { status: 400 });
  }
  const simulation = parseSimulation(request.cookies.get(SIM_COOKIE)?.value);
  const started = performance.now();
  try {
    const body = await predictions.getPredictions(buildingId, simulation, Date.now());
    if (!body) return NextResponse.json({ error: 'Building not found' }, { status: 404 });
    return NextResponse.json(body, {
      headers: { 'Cache-Control': 'no-store', 'Server-Timing': `total;dur=${(performance.now() - started).toFixed(1)}` },
    });
  } catch (err) {
    console.error('GET /api/predictions failed:', err);
    return NextResponse.json({ error: 'Failed to evaluate early warnings' }, { status: 500 });
  }
}

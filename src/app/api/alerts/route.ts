import { NextRequest, NextResponse } from 'next/server';
import { withTestOrigin } from '@/lib/integrations/testOrigin';
import { parseSimulation, parseSimulationHistory } from '@/lib/monitoring/scenarios';
import { monitoring } from '@/lib/monitoring/service';
import { SIM_COOKIE, SIM_HISTORY_COOKIE } from '@/lib/monitoring/types';

// GET /api/alerts?buildingId=ID → AlertsResponse
export async function GET(request: NextRequest) {
  const buildingId = request.nextUrl.searchParams.get('buildingId');
  if (!buildingId) {
    return NextResponse.json({ error: 'Missing required param: buildingId' }, { status: 400 });
  }
  const simulation = parseSimulation(request.cookies.get(SIM_COOKIE)?.value);
  const history = parseSimulationHistory(request.cookies.get(SIM_HISTORY_COOKIE)?.value);
  const started = performance.now();
  try {
    const result = await monitoring.getAlerts(buildingId, simulation, Date.now(), history);
    if (!result) return NextResponse.json({ error: 'Building not found' }, { status: 404 });
    return NextResponse.json(await withTestOrigin(result.response), {
      headers: {
        'Cache-Control': 'no-store',
        'Server-Timing': `eval;dur=${result.evaluationMs.toFixed(1)}, total;dur=${(performance.now() - started).toFixed(1)}`,
      },
    });
  } catch (err) {
    console.error('GET /api/alerts failed:', err);
    return NextResponse.json({ error: 'Failed to evaluate alerts' }, { status: 500 });
  }
}

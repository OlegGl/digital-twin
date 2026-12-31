import { NextRequest, NextResponse } from 'next/server';
import { guarded } from '@/lib/auth/route';
import { requestSimulation } from '@/lib/auth/simulation';
import { withTestOrigin } from '@/lib/integrations/testOrigin';
import { monitoring } from '@/lib/monitoring/service';

// GET /api/alerts?buildingId=ID → AlertsResponse
export const GET = guarded('view', async (request: NextRequest) => {
  const buildingId = request.nextUrl.searchParams.get('buildingId');
  if (!buildingId) {
    return NextResponse.json({ error: 'Missing required param: buildingId' }, { status: 400 });
  }
  const { simulation, history } = await requestSimulation(request);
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
});

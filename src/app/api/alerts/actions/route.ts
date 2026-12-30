import { NextRequest, NextResponse } from 'next/server';
import { AlertActionSchema } from '@/lib/monitoring/actionSchema';
import { parseSimulation, parseSimulationHistory } from '@/lib/monitoring/scenarios';
import { monitoring } from '@/lib/monitoring/service';
import { SIM_COOKIE, SIM_HISTORY_COOKIE } from '@/lib/monitoring/types';

// POST /api/alerts/actions  (AlertActionRequest) → { alert }
export async function POST(request: NextRequest) {
  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: 'Body must be JSON' }, { status: 400 });
  }
  const parsed = AlertActionSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: parsed.error.issues.map((i) => i.message).join('; '), issues: parsed.error.issues },
      { status: 400 },
    );
  }
  const simulation = parseSimulation(request.cookies.get(SIM_COOKIE)?.value);
  const history = parseSimulationHistory(request.cookies.get(SIM_HISTORY_COOKIE)?.value);
  try {
    const { note, ...rest } = parsed.data;
    const result = await monitoring.applyAction({ ...rest, ...(note ? { note } : {}) }, simulation, Date.now(), history);
    if (result.status === 'building-not-found') return NextResponse.json({ error: 'Building not found' }, { status: 404 });
    if (result.status === 'alert-not-found') return NextResponse.json({ error: 'Alert not found' }, { status: 404 });
    if (result.status === 'not-recordable') {
      return NextResponse.json({ error: 'This alert is not backed by real readings or by one of your simulation runs' }, { status: 409 });
    }
    if (result.status === 'too-many-actions') {
      return NextResponse.json({ error: 'This alert has reached the maximum number of recorded actions' }, { status: 409 });
    }
    if (result.status === 'unavailable') {
      return NextResponse.json({ error: 'Alert history is unavailable — the action was not recorded' }, { status: 503 });
    }
    return NextResponse.json({ alert: result.alert }, { headers: { 'Cache-Control': 'no-store' } });
  } catch (err) {
    console.error('POST /api/alerts/actions failed:', err);
    return NextResponse.json({ error: 'Failed to record action' }, { status: 500 });
  }
}

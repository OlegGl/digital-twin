import { NextRequest, NextResponse } from 'next/server';
import { currentSession, guarded } from '@/lib/auth/route';
import { requestSimulation } from '@/lib/auth/simulation';
import { recordAudit } from '@/lib/platform/server';
import { AlertActionSchema } from '@/lib/monitoring/actionSchema';
import { monitoring } from '@/lib/monitoring/service';

// POST /api/alerts/actions  (AlertActionRequest) → { alert }
export const POST = guarded('alerts.act', async (request: NextRequest) => {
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
  const { simulation, history } = await requestSimulation(request);
  try {
    const { note, ...rest } = parsed.data;
    // The typed name is what the timeline shows; the signed-in user's id is stored beside it.
    const result = await monitoring.applyAction({ ...rest, ...(note ? { note } : {}) }, simulation, Date.now(), history, { userId: currentSession().user.id });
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
    await recordAudit({
      session: currentSession(),
      action: `alert.${rest.action}`,
      target: { type: 'alert', id: rest.alertId },
      buildingId: rest.buildingId,
      detail: { enteredName: rest.actor, ...(note ? { note: note.slice(0, 200) } : {}) },
    });
    return NextResponse.json({ alert: result.alert }, { headers: { 'Cache-Control': 'no-store' } });
  } catch (err) {
    console.error('POST /api/alerts/actions failed:', err);
    return NextResponse.json({ error: 'Failed to record action' }, { status: 500 });
  }
});

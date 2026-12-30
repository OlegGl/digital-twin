import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { parseSimulation } from '@/lib/monitoring/scenarios';
import { applyAlertAction } from '@/lib/monitoring/service';
import { SIM_COOKIE } from '@/lib/monitoring/types';

const ActionSchema = z
  .object({
    buildingId: z.string().trim().min(1),
    alertId: z.string().trim().min(1).max(300),
    action: z.enum(['acknowledge', 'note', 'resolve', 'reopen']),
    actor: z.string().trim().min(1, 'actor is required').max(80),
    note: z.string().trim().max(2000).optional(),
  })
  .superRefine((value, ctx) => {
    if ((value.action === 'note' || value.action === 'resolve') && !value.note) {
      ctx.addIssue({ code: 'custom', path: ['note'], message: `note is required for "${value.action}"` });
    }
  });

// POST /api/alerts/actions  (AlertActionRequest) → { alert }
export async function POST(request: NextRequest) {
  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: 'Body must be JSON' }, { status: 400 });
  }
  const parsed = ActionSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: parsed.error.issues.map((i) => i.message).join('; '), issues: parsed.error.issues },
      { status: 400 },
    );
  }
  const simulation = parseSimulation(request.cookies.get(SIM_COOKIE)?.value);
  try {
    const { note, ...rest } = parsed.data;
    const result = await applyAlertAction({ ...rest, ...(note ? { note } : {}) }, simulation, Date.now());
    if (result.status === 'building-not-found') return NextResponse.json({ error: 'Building not found' }, { status: 404 });
    if (result.status === 'alert-not-found') return NextResponse.json({ error: 'Alert not found' }, { status: 404 });
    return NextResponse.json({ alert: result.alert }, { headers: { 'Cache-Control': 'no-store' } });
  } catch (err) {
    console.error('POST /api/alerts/actions failed:', err);
    return NextResponse.json({ error: 'Failed to record action' }, { status: 500 });
  }
}

import type { NextRequest } from 'next/server';
import { contextOf, fail, jsonBody, ok } from '@/lib/incidents/http';
import { incidents } from '@/lib/incidents/service';
import { DispatchInputSchema } from '@/lib/maintenance/serviceCore';
import { getSession, requirePermission } from '@/lib/platform/server';

// POST /api/incidents/[id]/dispatch { title, description, priority, assigneeUserId } → { incident }
// Sends a work order to the maintenance system and links it to the incident.
export async function POST(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  try {
    const session = requirePermission(await getSession(request), 'workorders.dispatch');
    const { id } = await params;
    const input = DispatchInputSchema.parse(await jsonBody(request));
    return ok({ incident: await incidents.dispatch(session, id, input, contextOf(request), request.nextUrl.origin) }, 201);
  } catch (err) {
    return fail('POST /api/incidents/[id]/dispatch', err);
  }
}

import type { NextRequest } from 'next/server';
import { asCaller, fail, jsonBody, ok } from '@/lib/incidents/http';
import { incidents } from '@/lib/incidents/service';
import { DispatchInputSchema } from '@/lib/maintenance/serviceCore';

// POST /api/incidents/[id]/dispatch { title, description, priority, assigneeUserId } → { incident }
// Sends a work order to the maintenance system and links it to the incident.
export async function POST(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  try {
    return await asCaller(request, 'workorders.dispatch', async (session, ctx) => {
      const { id } = await params;
      const input = DispatchInputSchema.parse(await jsonBody(request));
      return ok({ incident: await incidents.dispatch(session, id, input, ctx, request.nextUrl.origin) }, 201);
    });
  } catch (err) {
    return fail('POST /api/incidents/[id]/dispatch', err);
  }
}

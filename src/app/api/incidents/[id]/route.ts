import type { NextRequest } from 'next/server';
import { bad, contextOf, fail, jsonBody, ok } from '@/lib/incidents/http';
import { incidents } from '@/lib/incidents/service';
import { IncidentPatchSchema } from '@/lib/incidents/serviceCore';
import { getSession, requirePermission } from '@/lib/platform/server';

type Params = { params: Promise<{ id: string }> };

// GET /api/incidents/[id]?buildingId=ID → { incident: IncidentDetailView }
// (`buildingId` is only needed while the incident store is unavailable.)
export async function GET(request: NextRequest, { params }: Params) {
  try {
    const session = requirePermission(await getSession(request), 'view');
    const { id } = await params;
    const incident = await incidents.get(session, id, contextOf(request), request.nextUrl.searchParams.get('buildingId'));
    return incident ? ok({ incident }) : bad('Incident not found', 404);
  } catch (err) {
    return fail('GET /api/incidents/[id]', err);
  }
}

// PATCH /api/incidents/[id] { status?, title?, summary?, note? } → { incident }
export async function PATCH(request: NextRequest, { params }: Params) {
  try {
    const session = requirePermission(await getSession(request), 'incidents.manage');
    const { id } = await params;
    const patch = IncidentPatchSchema.parse(await jsonBody(request));
    return ok({ incident: await incidents.update(session, id, patch, contextOf(request)) });
  } catch (err) {
    return fail('PATCH /api/incidents/[id]', err);
  }
}

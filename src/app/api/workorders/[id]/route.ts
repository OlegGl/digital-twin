import type { NextRequest } from 'next/server';
import { fail, jsonBody, ok } from '@/lib/incidents/http';
import { jobFor } from '@/lib/incidents/job';
import { workOrders } from '@/lib/maintenance/service';
import { TechActionSchema } from '@/lib/maintenance/serviceCore';
import { getSession, requirePermission } from '@/lib/platform/server';

type Params = { params: Promise<{ id: string }> };

// GET /api/workorders/[id] → { job: TechJob } — the work order with what the technician needs on site.
export async function GET(request: NextRequest, { params }: Params) {
  try {
    const session = requirePermission(await getSession(request), 'view');
    const { id } = await params;
    return ok({ job: await jobFor(session, await workOrders.get(session, id)) });
  } catch (err) {
    return fail('GET /api/workorders/[id]', err);
  }
}

// POST /api/workorders/[id] (TechAction) → { job }
// accept · start · hold · complete · eta · note · hours · parts · photo (details only).
// A technician may only change work orders assigned to them (checked in the service).
export async function POST(request: NextRequest, { params }: Params) {
  try {
    const session = requirePermission(await getSession(request), 'workorders.update');
    const { id } = await params;
    const action = TechActionSchema.parse(await jsonBody(request));
    return ok({ job: await jobFor(session, await workOrders.act(session, id, action)) });
  } catch (err) {
    return fail('POST /api/workorders/[id]', err);
  }
}

import type { NextRequest } from 'next/server';
import { refreshFollowUps } from '@/lib/incidents/followUp';
import { asCaller, fail, jsonBody, ok } from '@/lib/incidents/http';
import { jobFor } from '@/lib/incidents/job';
import { incidents } from '@/lib/incidents/service';
import { workOrders } from '@/lib/maintenance/service';
import { TechActionSchema } from '@/lib/maintenance/serviceCore';

type Params = { params: Promise<{ id: string }> };

// GET /api/workorders/[id] → { job: TechJob } — the work order with what the technician needs on site.
export async function GET(request: NextRequest, { params }: Params) {
  try {
    return await asCaller(request, 'view', async (session, ctx) => {
      const { id } = await params;
      let order = await workOrders.get(session, id);
      if (await refreshFollowUps(incidents, session, [order], ctx)) order = await workOrders.get(session, id);
      return ok({ job: await jobFor(session, order) });
    });
  } catch (err) {
    return fail('GET /api/workorders/[id]', err);
  }
}

// POST /api/workorders/[id] (TechAction) → { job }
// accept · start · hold · complete · reopen · eta · note · hours · parts · photo (details only).
// A technician may only change work orders assigned to them (checked in the service).
// Status changes are validated against the transition rules in the service; `reopen`
// is only possible on a completed job the twin marked "needs another look".
export async function POST(request: NextRequest, { params }: Params) {
  try {
    return await asCaller(request, 'workorders.update', async (session) => {
      const { id } = await params;
      const action = TechActionSchema.parse(await jsonBody(request));
      return ok({ job: await jobFor(session, await workOrders.act(session, id, action)) });
    });
  } catch (err) {
    return fail('POST /api/workorders/[id]', err);
  }
}

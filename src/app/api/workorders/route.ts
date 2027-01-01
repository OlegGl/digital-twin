import type { NextRequest } from 'next/server';
import { refreshFollowUps } from '@/lib/incidents/followUp';
import { asCaller, fail, ok } from '@/lib/incidents/http';
import { incidents } from '@/lib/incidents/service';
import { summarizeOrder } from '@/lib/incidents/serviceCore';
import { workOrders } from '@/lib/maintenance/service';

/** The caller's buildings; empty when they cannot be listed — the jobs are still served, without their location. */
async function buildingIndex(): Promise<Array<{ id: string; name: string; address: string }>> {
  try {
    // Loaded on use: the building queries need a database connection to even load.
    const { listBuildings } = await import('@/lib/dbQueries');
    return await listBuildings();
  } catch {
    return [];
  }
}

// GET /api/workorders?assignee=me|<userId> → { workOrders: WorkOrderSummary[], assigneeUserId }
// A technician always gets their own list; roles that dispatch may ask for anyone's, or for all.
// A job completed a while ago whose readings are still out of limits comes back marked
// "needs another look" (`followUp`) — checked here as well, so it reaches a technician
// who is looking at nothing but this list.
export async function GET(request: NextRequest) {
  try {
    return await asCaller(request, 'view', async (session, ctx) => {
      const assignee = request.nextUrl.searchParams.get('assignee');
      let orders = await workOrders.list(session, { assignee });
      if (await refreshFollowUps(incidents, session, orders, ctx)) orders = await workOrders.list(session, { assignee });
      // The list spans every building of the organisation: each job says where it is.
      const buildings = new Map((await buildingIndex()).map((b) => [b.id, { name: b.name, address: b.address }]));
      return ok({
        workOrders: orders.map((o) => ({ ...summarizeOrder(o), location: buildings.get(o.buildingId) ?? null })),
        userId: session.user.id,
      });
    });
  } catch (err) {
    return fail('GET /api/workorders', err);
  }
}

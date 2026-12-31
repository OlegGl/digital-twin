import type { NextRequest } from 'next/server';
import { fail, ok } from '@/lib/incidents/http';
import { summarizeOrder } from '@/lib/incidents/serviceCore';
import { workOrders } from '@/lib/maintenance/service';
import { getSession, requirePermission } from '@/lib/platform/server';

// GET /api/workorders?assignee=me|<userId> → { workOrders: WorkOrderSummary[], assigneeUserId }
// A technician always gets their own list; roles that dispatch may ask for anyone's, or for all.
export async function GET(request: NextRequest) {
  try {
    const session = requirePermission(await getSession(request), 'view');
    const assignee = request.nextUrl.searchParams.get('assignee');
    const orders = await workOrders.list(session, { assignee });
    return ok({ workOrders: orders.map(summarizeOrder), userId: session.user.id });
  } catch (err) {
    return fail('GET /api/workorders', err);
  }
}

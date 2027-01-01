import type { NextRequest } from 'next/server';
import { fail, ok } from '@/lib/incidents/http';
import { workOrders } from '@/lib/maintenance/service';
import { getSession, requirePermission } from '@/lib/platform/server';

// GET /api/workorders/assignees → { technicians: [{ id, name }] } — who a work order can be sent to.
export async function GET(request: NextRequest) {
  try {
    const session = requirePermission(await getSession(request), 'workorders.dispatch');
    const technicians = await workOrders.technicians(session);
    return ok({ technicians: technicians.map((t) => ({ id: t.id, name: t.name })) });
  } catch (err) {
    return fail('GET /api/workorders/assignees', err);
  }
}

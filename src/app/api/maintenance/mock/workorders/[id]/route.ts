import type { NextRequest } from 'next/server';
import { bad, fail, jsonBody, ok } from '@/lib/incidents/http';
import { mockMaintenance } from '@/lib/maintenance/service';
import { MOCK_BANNER, MOCK_LABEL, MockActionSchema } from '@/lib/maintenance/mock/system';
import { PermissionDeniedError, can } from '@/lib/platform';
import { getSession, recordAudit, requirePermission } from '@/lib/platform/server';

type Params = { params: Promise<{ id: string }> };

// GET /api/maintenance/mock/workorders/[id] → { system, notice, workOrder: MockOrder } (TEST DATA)
export async function GET(request: NextRequest, { params }: Params) {
  try {
    const session = requirePermission(await getSession(request), 'view');
    const { id } = await params;
    const order = await mockMaintenance.get(id);
    if (!order || order.customerRef !== session.tenantId) return bad('Work order not found', 404);
    return ok({ system: MOCK_LABEL, notice: MOCK_BANNER, test: true, workOrder: order });
  } catch (err) {
    return fail('GET /api/maintenance/mock/workorders/[id]', err);
  }
}

// POST /api/maintenance/mock/workorders/[id] (MockAction) → { workOrder }
// Acting INSIDE the mock system (as its technician or back office). The mock then
// reports the change to the twin through the webhook path, like a real system.
// A technician may only act on work orders assigned to them.
export async function POST(request: NextRequest, { params }: Params) {
  try {
    const session = requirePermission(await getSession(request), 'workorders.update');
    const { id } = await params;
    const order = await mockMaintenance.get(id);
    if (!order || order.customerRef !== session.tenantId) return bad('Work order not found', 404);
    if (!can(session.user.role, 'workorders.dispatch') && order.assigneeId !== session.user.id) throw new PermissionDeniedError('workorders.update');
    const body = (await jsonBody(request)) as Record<string, unknown>;
    // The actor is the signed-in person, whatever the body says.
    // Reopening a finished job is not offered here: it happens from the twin's job page, and only
    // after the twin found the readings still out of limits (`workOrders.act(…, { type: 'reopen' })`).
    if (body?.type === 'reopen') return bad('A completed job is reopened from the technician’s job page in the twin, when the readings are still out of limits', 409);
    const action = MockActionSchema.parse({ ...body, actor: session.user.name, ...(body?.type === 'accept' ? { actorId: session.user.id } : {}) });
    const updated = await mockMaintenance.act(id, action);
    await recordAudit({
      session, action: `mock_maintenance.${action.type}`, target: { type: 'mock_work_order', id },
      // Several people can share one account (the demo personas): the session tells them apart.
      detail: { from: order.status, status: updated.status, sessionId: session.id },
    });
    return ok({ workOrder: updated });
  } catch (err) {
    return fail('POST /api/maintenance/mock/workorders/[id]', err);
  }
}

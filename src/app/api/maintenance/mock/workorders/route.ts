import type { NextRequest } from 'next/server';
import { fail, ok } from '@/lib/incidents/http';
import { mockMaintenance, workOrders } from '@/lib/maintenance/service';
import { MOCK_BANNER, MOCK_LABEL } from '@/lib/maintenance/mock/system';
import { getSession, requirePermission } from '@/lib/platform/server';

// GET /api/maintenance/mock/workorders → { system, notice, workOrders: MockOrder[] }
// The mock maintenance system's own list (TEST DATA) — what "the other system" holds for this organisation.
export async function GET(request: NextRequest) {
  try {
    const session = requirePermission(await getSession(request), 'view');
    return ok({ system: MOCK_LABEL, notice: MOCK_BANNER, test: true, workOrders: await mockMaintenance.list(session.tenantId) });
  } catch (err) {
    return fail('GET /api/maintenance/mock/workorders', err);
  }
}

// DELETE /api/maintenance/mock/workorders?finished=1 → { removed }
// "Clear completed test jobs": removes the completed and cancelled work orders that were raised for
// SIMULATED incidents, here and in the twin's mirror. Administrators only (`integrations.manage` —
// the maintenance system is one of the connected systems). Jobs of real alarms and open jobs stay.
export async function DELETE(request: NextRequest) {
  try {
    const session = requirePermission(await getSession(request), 'integrations.manage');
    if (request.nextUrl.searchParams.get('finished') !== '1') return ok({ error: 'Say what to clear: ?finished=1' }, 400);
    return ok(await workOrders.clearCompletedTestJobs(session));
  } catch (err) {
    return fail('DELETE /api/maintenance/mock/workorders', err);
  }
}

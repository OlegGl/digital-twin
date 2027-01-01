import type { NextRequest } from 'next/server';
import { fail, ok } from '@/lib/incidents/http';
import { mockMaintenance } from '@/lib/maintenance/service';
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

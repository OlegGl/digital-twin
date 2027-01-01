import type { NextRequest } from 'next/server';
import { listAuditEvents } from '@/lib/auth/auditLog';
import { authErrorResponse, json } from '@/lib/auth/http';
import { currentTenantScope, guarded } from '@/lib/auth/route';

// GET /api/audit?action=user.&search=…&buildingId=…&from=…&to=…&before=…&limit=50 → { events, nextBefore }
// The audit trail of the caller's organisation, newest first.
export const GET = guarded('audit.view', async (request: NextRequest) => {
  const p = request.nextUrl.searchParams;
  const limit = Number(p.get('limit') ?? '50');
  try {
    const page = await listAuditEvents(currentTenantScope(), {
      action: p.get('action') ?? undefined,
      search: p.get('search') ?? undefined,
      buildingId: p.get('buildingId') ?? undefined,
      from: p.get('from') ?? undefined,
      to: p.get('to') ?? undefined,
      before: p.get('before') ?? undefined,
      limit: Number.isFinite(limit) ? limit : 50,
    });
    return json(page);
  } catch (err) {
    return authErrorResponse(err, 'GET /api/audit');
  }
});

import type { NextRequest } from 'next/server';
import { failure, json } from '@/lib/costing/http';
import { costing } from '@/lib/costing/server';
import { getSession, requirePermission } from '@/lib/platform/server';

export const dynamic = 'force-dynamic';

/**
 * GET /api/costs/book?buildingId=… → CostBook — the tenant's effective tariffs
 * and assumptions in one answer (stored rows over the demo defaults; rows for
 * the building over tenant-wide rows). The browser computes its estimates from
 * this. Needs `financials.view`.
 */
export async function GET(request: NextRequest) {
  try {
    const session = requirePermission(await getSession(request), 'financials.view');
    return json(await costing.book(session.tenantId, request.nextUrl.searchParams.get('buildingId') || null));
  } catch (err) {
    return failure(err, 'GET /api/costs/book');
  }
}

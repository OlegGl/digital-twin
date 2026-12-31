import type { NextRequest } from 'next/server';
import { failure, json } from '@/lib/costing/http';
import { DEFAULT_SUMMARY_DAYS, MAX_SUMMARY_DAYS, summaryFor } from '@/lib/costing/server';
import { getSession, requirePermission } from '@/lib/platform/server';

export const dynamic = 'force-dynamic';

/**
 * GET /api/costs/summary?buildingId=…&days=30 → CostSummary — the money view
 * of a building over the last `days`: cost of its faults, estimated avoided
 * cost, modelled against reported energy, emissions, and the possible upside
 * that is not included in any total. Needs `financials.view`.
 */
export async function GET(request: NextRequest) {
  try {
    const session = requirePermission(await getSession(request), 'financials.view');
    const params = request.nextUrl.searchParams;
    const buildingId = params.get('buildingId');
    if (!buildingId) return json({ error: 'Missing required param: buildingId' }, 400);
    const raw = params.get('days');
    const days = raw === null ? DEFAULT_SUMMARY_DAYS : Number(raw);
    if (!Number.isInteger(days) || days < 1 || days > MAX_SUMMARY_DAYS) {
      return json({ error: `days must be a whole number from 1 to ${MAX_SUMMARY_DAYS}` }, 400);
    }
    return json(await summaryFor(session, buildingId, days, request));
  } catch (err) {
    return failure(err, 'GET /api/costs/summary');
  }
}

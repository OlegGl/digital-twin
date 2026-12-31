import type { NextRequest } from 'next/server';
import { failure, json, readJson } from '@/lib/costing/http';
import { EstimateRequestSchema, estimateFor } from '@/lib/costing/server';
import { getSession, requirePermission } from '@/lib/platform/server';

export const dynamic = 'force-dynamic';

/**
 * POST /api/costs/estimate → { buildingId, generatedAt, estimate: CostEstimate, degraded? }
 *
 *   { kind: "alert",      buildingId, alertId }              cost of a fault: so far, per hour, per day
 *   { kind: "prediction", buildingId, sensorId }             an early warning: if ignored vs act now
 *   { kind: "whatif",     buildingId, changes?, hours? }     a what-if scenario against its baseline
 *   { kind: "incident",   buildingId, alertIds, incidentId? } the member alerts of an incident together
 *
 * A calculation only: nothing is stored. Needs `financials.view`. The
 * requester's simulated faults (`dt_sim` cookie) are applied as for /api/alerts.
 */
export async function POST(request: NextRequest) {
  try {
    const session = requirePermission(await getSession(request), 'financials.view');
    const parsed = EstimateRequestSchema.safeParse(await readJson(request));
    if (!parsed.success) {
      return json({ error: 'Invalid estimate request', issues: parsed.error.issues.map((i) => ({ path: i.path.join('.'), message: i.message })) }, 400);
    }
    return json(await estimateFor(session, parsed.data, request));
  } catch (err) {
    return failure(err, 'POST /api/costs/estimate');
  }
}

/**
 * "Still out of limits after the fix" has to reach the technician even when
 * nobody in the office has the incident open: the technician's own screens
 * (`/tech`, polling `/api/workorders`) trigger the readings check too.
 *
 * The check itself is the incident service's (`load` → `followUp`): it only
 * looks at incidents of the requester's own view, so a technician whose
 * browser does not carry the simulation of a simulated incident changes
 * nothing about it. Request-driven, bounded: at most a few buildings per call.
 */
import type { Session, WorkOrder } from '@/lib/platform';
import { VERIFY_GRACE_MS } from './reconcile';
import type { IncidentService, RequestContext } from './serviceCore';

/** A completed job is watched for this long after completion. */
export const FOLLOW_UP_WATCH_MS = 24 * 3_600_000;
const MAX_BUILDINGS = 3;

/** Whether a work order's "needs another look" mark may need setting or withdrawing. */
export function followUpDue(order: WorkOrder, now: number): boolean {
  if (!order.incidentId) return false;
  if (order.followUp?.state === 'needs-another-look') return true; // may have to be withdrawn
  if (order.status !== 'completed' || !order.completedAt) return false;
  if (order.followUp && order.followUp.completedAt === order.completedAt) return false;
  const age = now - Date.parse(order.completedAt);
  return age >= VERIFY_GRACE_MS && age < FOLLOW_UP_WATCH_MS;
}

/**
 * Runs the readings check for the buildings of the work orders that are due.
 * Returns true when it ran (the caller then reads the work orders again).
 */
export async function refreshFollowUps(incidents: Pick<IncidentService, 'list'>, session: Session, orders: WorkOrder[], ctx: RequestContext): Promise<boolean> {
  const buildings = [...new Set(orders.filter((o) => followUpDue(o, ctx.now)).map((o) => o.buildingId))].slice(0, MAX_BUILDINGS);
  if (buildings.length === 0) return false;
  await Promise.all(
    buildings.map((buildingId) =>
      incidents.list(session, buildingId, ctx).catch((err) => {
        console.warn('[work orders] readings check for completed jobs failed', err);
        return null;
      }),
    ),
  );
  return true;
}

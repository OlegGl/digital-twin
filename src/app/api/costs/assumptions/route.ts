import { rateHandlers } from '@/lib/costing/http';

export const dynamic = 'force-dynamic';

/**
 * GET  /api/costs/assumptions → { assumptions: Rate[] }              (financials.view)
 * PUT  /api/costs/assumptions   { key, value, low, high, origin?, reference?, notes? } → { rate }   (costs.edit)
 * POST /api/costs/assumptions   { action: "reset", key } → { rate } — back to the demo default       (costs.edit)
 *
 * Tenant-scoped; every write is recorded in the audit trail.
 */
const handlers = rateHandlers('assumption');
export const GET = handlers.GET;
export const PUT = handlers.PUT;
export const POST = handlers.POST;

import { rateHandlers } from '@/lib/costing/http';

export const dynamic = 'force-dynamic';

/**
 * GET  /api/costs/tariffs → { tariffs: Rate[] }                      (financials.view)
 * PUT  /api/costs/tariffs   { key, value, low, high, origin?, reference?, notes?, effectiveFrom? } → { rate }   (costs.edit)
 * POST /api/costs/tariffs   { action: "reset", key } → { rate } — back to the demo default                     (costs.edit)
 *
 * Tenant-scoped; every write is recorded in the audit trail.
 */
const handlers = rateHandlers('tariff');
export const GET = handlers.GET;
export const PUT = handlers.PUT;
export const POST = handlers.POST;

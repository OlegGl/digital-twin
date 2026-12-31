/**
 * Reading and editing a tenant's cost book over a `CostStore`. No framework,
 * no database import: the store is passed in, so this runs in tests as it
 * does on the server.
 */
import { z } from 'zod';
import type { CostAssumption, Tariff } from '@/lib/platform';
import { buildCostBook, defaultAssumption, defaultTariff, listRates, rateId } from './book';
import { defaultRate } from './defaults';
import type { CostStore } from './store';
import type { CostBook, Rate } from './types';

export const DEGRADED_COSTS = 'Stored tariffs and assumptions are unavailable — the built-in demo defaults are used.';

/** An edit the caller got wrong (400) or a key that does not exist (404). */
export class CostingError extends Error {
  constructor(message: string, readonly status: number, readonly code = 'invalid-cost-edit') {
    super(message);
    this.name = 'CostingError';
  }
}

/**
 * One edit of a tariff or an assumption. The value is always a range. A
 * changed value is `configured` (typed in by an administrator) unless it is
 * declared a published figure (`real`), which needs its source.
 */
export const RateEditSchema = z
  .object({
    key: z.string().min(1).max(120),
    value: z.number().finite().min(0),
    low: z.number().finite().min(0),
    high: z.number().finite().min(0),
    origin: z.enum(['configured', 'real']).default('configured'),
    reference: z.string().trim().max(500).nullable().optional(),
    notes: z.string().trim().max(1000).nullable().optional(),
    effectiveFrom: z.string().datetime({ offset: true }).nullable().optional(),
  })
  .strict()
  .refine((e) => e.low <= e.value && e.value <= e.high, { message: 'Enter low ≤ expected ≤ high' })
  .refine((e) => e.origin !== 'real' || !!e.reference, { message: 'A published rate needs its source (a link or the name of the schedule)' });
export type RateEdit = z.infer<typeof RateEditSchema>;

export interface RateList {
  rates: Rate[];
  degraded?: string;
}

export function createCostingService({ store, warn = (m: string, e?: unknown) => console.warn(m, e ?? '') }: { store: CostStore; warn?: (message: string, err?: unknown) => void }) {
  /** The effective book. Never throws: when the store cannot be read, the built-in defaults are used and the book says so. */
  async function book(tenantId: string, buildingId: string | null = null): Promise<CostBook> {
    try {
      const [tariffs, assumptions] = await Promise.all([store.listTariffs(tenantId), store.listAssumptions(tenantId)]);
      return buildCostBook({ tenantId, buildingId, tariffs, assumptions });
    } catch (err) {
      warn('[costing] cost book unavailable, using built-in defaults', err);
      return buildCostBook({ tenantId, buildingId, degraded: DEGRADED_COSTS });
    }
  }

  async function list(tenantId: string, source: Rate['source']): Promise<RateList> {
    const b = await book(tenantId);
    return { rates: listRates(b).filter((r) => r.source === source), ...(b.degraded ? { degraded: b.degraded } : {}) };
  }

  function known(source: Rate['source'], key: string) {
    const d = defaultRate(key);
    if (!d || d.source !== source) throw new CostingError(`Unknown ${source} "${key}"`, 404, 'unknown-rate');
    return d;
  }

  async function saved(tenantId: string, key: string): Promise<Rate> {
    const b = await book(tenantId);
    return b.rates[key];
  }

  /** Stores an edited value for the tenant (tenant-wide row). */
  async function edit(tenantId: string, source: Rate['source'], input: unknown): Promise<Rate> {
    const parsed = RateEditSchema.safeParse(input);
    if (!parsed.success) throw new CostingError(parsed.error.issues[0]?.message ?? 'Invalid edit', 400);
    const e = parsed.data;
    const d = known(source, e.key);
    if (d.unit === 'probability' && e.high > 1) throw new CostingError('A probability is between 0 and 1', 400);
    const now = new Date().toISOString();
    if (source === 'tariff') {
      const base = defaultTariff(d, tenantId, now);
      const row: Tariff = {
        ...base,
        rate: e.value,
        structure: { key: d.key, low: e.low, high: e.high, notes: e.notes ?? d.notes },
        origin: e.origin,
        source: e.reference || null,
        effectiveFrom: e.effectiveFrom ?? null,
      };
      await store.upsertTariff(row);
    } else {
      const base = defaultAssumption(d, tenantId, now);
      const row: CostAssumption = {
        ...base, value: e.value, low: e.low, high: e.high, origin: e.origin, source: e.reference || null, notes: e.notes ?? d.notes,
      };
      await store.upsertAssumption(row);
    }
    return saved(tenantId, e.key);
  }

  /** Puts the built-in demo default back (origin `generated` again). */
  async function reset(tenantId: string, source: Rate['source'], key: unknown): Promise<Rate> {
    if (typeof key !== 'string' || !key) throw new CostingError('key is required', 400);
    const d = known(source, key);
    const now = new Date().toISOString();
    if (source === 'tariff') await store.upsertTariff(defaultTariff(d, tenantId, now));
    else await store.upsertAssumption(defaultAssumption(d, tenantId, now));
    return saved(tenantId, key);
  }

  return { book, list, edit, reset, rateId };
}

export type CostingService = ReturnType<typeof createCostingService>;

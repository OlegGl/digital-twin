/**
 * Money as a range, and the inputs behind it (tariffs, cost assumptions).
 * Contracts and pure helpers only — team D owns the estimating (src/lib/costing).
 *
 * A dollar figure in this product is always an estimate: it is shown as a
 * range, and `basis` names the assumptions it was computed from so the screen
 * can show where the number comes from.
 */
import { z } from 'zod';
import { ValueOriginSchema } from './origin';

const Iso = z.string().datetime({ offset: true });

export const MoneySchema = z
  .object({
    low: z.number().finite(),
    expected: z.number().finite(),
    high: z.number().finite(),
    /** ISO 4217, e.g. "USD". */
    currency: z.string().regex(/^[A-Z]{3}$/),
    /** Ids of the `Tariff`s and `CostAssumption`s the figure rests on. */
    basis: z.array(z.string()),
  })
  .refine((m) => m.low <= m.expected && m.expected <= m.high, { message: 'Money must satisfy low ≤ expected ≤ high' });
export type Money = z.infer<typeof MoneySchema>;

/** Builds a `Money`, ordering the three figures and de-duplicating the basis. */
export function money(low: number, expected: number, high: number, currency = 'USD', basis: readonly string[] = []): Money {
  const [a, b, c] = [low, expected, high].sort((x, y) => x - y);
  return { low: a, expected: b, high: c, currency, basis: [...new Set(basis)] };
}

/** Sum of ranges in one currency (low+low, expected+expected, high+high); the bases are merged. */
export function addMoney(first: Money, ...rest: Money[]): Money {
  let { low, expected, high } = first;
  const basis = [...first.basis];
  for (const m of rest) {
    if (m.currency !== first.currency) throw new Error(`Cannot add ${m.currency} to ${first.currency}`);
    low += m.low;
    expected += m.expected;
    high += m.high;
    basis.push(...m.basis);
  }
  return { low, expected, high, currency: first.currency, basis: [...new Set(basis)] };
}

/** A range multiplied by a non-negative factor (e.g. hours, or a count). */
export function scaleMoney(m: Money, factor: number): Money {
  if (!Number.isFinite(factor) || factor < 0) throw new Error('scaleMoney: factor must be a non-negative number');
  return { ...m, low: m.low * factor, expected: m.expected * factor, high: m.high * factor };
}

/** "$1,250" — whole currency units; cents only for amounts under 10. */
export function formatAmount(amount: number, currency = 'USD'): string {
  const digits = Math.abs(amount) < 10 && !Number.isInteger(amount) ? 2 : 0;
  return new Intl.NumberFormat('en-US', {
    style: 'currency',
    currency,
    minimumFractionDigits: digits,
    maximumFractionDigits: digits,
  }).format(amount);
}

/** "$1,200 – $3,400", or a single figure when the range collapses at display precision. */
export function formatMoneyRange(m: Money): string {
  const low = formatAmount(m.low, m.currency);
  const high = formatAmount(m.high, m.currency);
  return low === high ? low : `${low} – ${high}`;
}

/** "$1,200 – $3,400 (expected $2,100)" — the standard way to show an estimate. */
export function formatMoney(m: Money): string {
  const range = formatMoneyRange(m);
  const expected = formatAmount(m.expected, m.currency);
  return range === expected ? range : `${range} (expected ${expected})`;
}

export const TARIFF_KINDS = ['electricity', 'gas', 'water', 'steam', 'carbon', 'demand', 'other'] as const;
export const TariffKindSchema = z.enum(TARIFF_KINDS);
export type TariffKind = z.infer<typeof TariffKindSchema>;

/** What a unit of a utility costs. A time-of-use schedule goes in `structure`. */
export const TariffSchema = z.object({
  id: z.string().min(1),
  tenantId: z.string().min(1),
  /** null = applies to every building of the tenant. */
  buildingId: z.string().nullable(),
  kind: TariffKindSchema,
  name: z.string().min(1),
  /** Flat (or average) rate per `unit`. */
  rate: z.number().finite(),
  /** What the rate is per, e.g. "kWh", "therm", "kgal", "kW-month", "tCO2e". */
  unit: z.string().min(1),
  currency: z.string().regex(/^[A-Z]{3}$/),
  /** Optional detail the estimator understands (time-of-use bands, tiers, fixed charges). */
  structure: z.record(z.string(), z.unknown()).default({}),
  origin: ValueOriginSchema,
  /** Where a published rate was read from (name or URL), or who configured it. */
  source: z.string().nullable().optional(),
  effectiveFrom: Iso.nullable().optional(),
  effectiveTo: Iso.nullable().optional(),
  updatedAt: Iso,
});
export type Tariff = z.infer<typeof TariffSchema>;

/**
 * One named number the estimates rest on — a labour rate, the cost of an hour
 * of lost cooling, an insurance deductible. `low`/`high` carry its uncertainty
 * into the resulting `Money` range.
 */
export const CostAssumptionSchema = z
  .object({
    id: z.string().min(1),
    tenantId: z.string().min(1),
    /** null = applies to every building of the tenant. */
    buildingId: z.string().nullable(),
    /** Stable machine name, unique per tenant + building, e.g. "labour.hvac.hourly". */
    key: z.string().regex(/^[a-z0-9][a-z0-9._-]*$/),
    label: z.string().min(1),
    value: z.number().finite(),
    low: z.number().finite(),
    high: z.number().finite(),
    /** e.g. "USD/h", "USD/event", "%", "h". */
    unit: z.string().min(1),
    origin: ValueOriginSchema,
    source: z.string().nullable().optional(),
    notes: z.string().nullable().optional(),
    updatedAt: Iso,
  })
  .refine((a) => a.low <= a.value && a.value <= a.high, { message: 'Assumption must satisfy low ≤ value ≤ high' });
export type CostAssumption = z.infer<typeof CostAssumptionSchema>;

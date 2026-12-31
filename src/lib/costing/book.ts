/**
 * The cost book: built-in defaults overlaid with a tenant's stored tariffs and
 * assumptions, and the small helpers every estimator builds its lines with.
 * Pure.
 */
import {
  DEMO_TENANT_ID, money, type CostAssumption, type Money, type Tariff, type ValueOrigin,
} from '@/lib/platform';
import { DEFAULT_RATES, defaultRate, type DefaultRate } from './defaults';
import {
  MARK_LABEL, type CostBook, type CostEstimate, type CostGroup, type CostLine, type CostTerm, type EstimateMark, type Range, type Rate,
} from './types';

export const CURRENCY = 'USD';

// ─── ids and storage shapes ──────────────────────────────────────────────────

/** The id a rate is stored under: one row per tenant, key and (optionally) building. */
export function rateId(source: 'tariff' | 'assumption', tenantId: string, key: string, buildingId: string | null = null): string {
  return `${source}:${tenantId}:${key}${buildingId ? `:${buildingId}` : ''}`;
}

/** Tariff units carry no currency ("kWh"); rates show it ("$/kWh"). */
const tariffUnit = (unit: string) => unit.replace(/^\$\//, '');
const rateUnitOfTariff = (unit: string) => (unit.startsWith('$/') ? unit : `$/${unit}`);
/** Assumption units use "USD/h" in storage and "$/h" on screen. */
const storedUnit = (unit: string) => unit.replace(/^\$/, 'USD');
const shownUnit = (unit: string) => unit.replace(/^USD/, '$');

/** The key of a stored tariff: kept in `structure.key` (the table has no key column). */
export function tariffKey(t: Pick<Tariff, 'structure'>): string | null {
  const key = (t.structure as Record<string, unknown> | undefined)?.key;
  return typeof key === 'string' && key ? key : null;
}

const num = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null);

/** A built-in default as the platform `Tariff` it is stored as. */
export function defaultTariff(d: DefaultRate, tenantId: string, updatedAt = '2026-01-01T00:00:00.000Z'): Tariff {
  return {
    id: rateId('tariff', tenantId, d.key),
    tenantId,
    buildingId: null,
    kind: d.tariffKind ?? 'other',
    name: d.label,
    rate: d.value,
    unit: tariffUnit(d.unit),
    currency: CURRENCY,
    structure: { key: d.key, low: d.low, high: d.high, notes: d.notes },
    origin: d.origin,
    source: d.reference ?? null,
    effectiveFrom: null,
    effectiveTo: null,
    updatedAt,
  };
}

/** A built-in default as the platform `CostAssumption` it is stored as. */
export function defaultAssumption(d: DefaultRate, tenantId: string, updatedAt = '2026-01-01T00:00:00.000Z'): CostAssumption {
  return {
    id: rateId('assumption', tenantId, d.key),
    tenantId,
    buildingId: null,
    key: d.key,
    label: d.label,
    value: d.value,
    low: d.low,
    high: d.high,
    unit: storedUnit(d.unit),
    origin: d.origin,
    source: d.reference ?? null,
    notes: d.notes,
    updatedAt,
  };
}

export function defaultTariffs(tenantId: string = DEMO_TENANT_ID): Tariff[] {
  return DEFAULT_RATES.filter((d) => d.source === 'tariff').map((d) => defaultTariff(d, tenantId));
}

export function defaultAssumptions(tenantId: string = DEMO_TENANT_ID): CostAssumption[] {
  return DEFAULT_RATES.filter((d) => d.source === 'assumption').map((d) => defaultAssumption(d, tenantId));
}

function rateFromDefault(d: DefaultRate, tenantId: string): Rate {
  return {
    id: rateId(d.source, tenantId, d.key),
    key: d.key,
    source: d.source,
    ...(d.tariffKind ? { tariffKind: d.tariffKind } : {}),
    label: d.label,
    unit: d.unit,
    low: d.low,
    value: d.value,
    high: d.high,
    origin: d.origin,
    reference: d.reference ?? null,
    notes: d.notes,
    effectiveFrom: null,
    updatedAt: null,
    group: d.group,
    feeds: d.feeds,
    isDefault: true,
  };
}

const sameNumber = (a: number, b: number) => Math.abs(a - b) <= 1e-9 * Math.max(1, Math.abs(a), Math.abs(b));

function rateFromTariff(t: Tariff, key: string, d: DefaultRate | null): Rate {
  const s = (t.structure ?? {}) as Record<string, unknown>;
  const low = Math.min(num(s.low) ?? t.rate, t.rate);
  const high = Math.max(num(s.high) ?? t.rate, t.rate);
  return {
    id: t.id,
    key,
    source: 'tariff',
    tariffKind: t.kind,
    label: t.name,
    unit: rateUnitOfTariff(t.unit),
    low,
    value: t.rate,
    high,
    origin: t.origin,
    reference: t.source ?? null,
    notes: typeof s.notes === 'string' ? s.notes : d?.notes ?? null,
    effectiveFrom: t.effectiveFrom ?? null,
    updatedAt: t.updatedAt,
    group: d?.group ?? 'Utility tariffs',
    feeds: d?.feeds ?? [],
    isDefault: !!d && t.origin === d.origin && sameNumber(t.rate, d.value) && sameNumber(low, d.low) && sameNumber(high, d.high),
  };
}

function rateFromAssumption(a: CostAssumption, d: DefaultRate | null): Rate {
  return {
    id: a.id,
    key: a.key,
    source: 'assumption',
    label: a.label,
    unit: shownUnit(a.unit),
    low: a.low,
    value: a.value,
    high: a.high,
    origin: a.origin,
    reference: a.source ?? null,
    notes: a.notes ?? d?.notes ?? null,
    effectiveFrom: null,
    updatedAt: a.updatedAt,
    group: d?.group ?? 'Other',
    feeds: d?.feeds ?? [],
    isDefault: !!d && a.origin === d.origin && sameNumber(a.value, d.value) && sameNumber(a.low, d.low) && sameNumber(a.high, d.high),
  };
}

export interface BuildCostBookArgs {
  tenantId: string;
  buildingId?: string | null;
  tariffs?: readonly Tariff[];
  assumptions?: readonly CostAssumption[];
  degraded?: string;
}

/**
 * The effective book of a tenant: every built-in default, replaced by the
 * tenant's stored row of the same key where there is one. A row for
 * `buildingId` wins over a tenant-wide row. Rows of another tenant are ignored.
 */
export function buildCostBook({ tenantId, buildingId = null, tariffs = [], assumptions = [], degraded }: BuildCostBookArgs): CostBook {
  const rates: Record<string, Rate> = {};
  for (const d of DEFAULT_RATES) rates[d.key] = rateFromDefault(d, tenantId);

  const applies = (row: { tenantId: string; buildingId: string | null }) =>
    row.tenantId === tenantId && (row.buildingId === null || row.buildingId === buildingId);
  // Tenant-wide rows first, building rows last, so the more specific one wins.
  const specificLast = <T extends { buildingId: string | null }>(rows: readonly T[]) =>
    [...rows].sort((a, b) => Number(a.buildingId !== null) - Number(b.buildingId !== null));

  for (const t of specificLast(tariffs.filter(applies))) {
    const key = tariffKey(t);
    if (!key) continue;
    rates[key] = rateFromTariff(t, key, defaultRate(key));
  }
  for (const a of specificLast(assumptions.filter(applies))) {
    rates[a.key] = rateFromAssumption(a, defaultRate(a.key));
  }
  return { tenantId, buildingId, currency: CURRENCY, rates, ...(degraded ? { degraded } : {}) };
}

/** The book of built-in defaults alone. */
export function defaultCostBook(tenantId: string = DEMO_TENANT_ID, buildingId: string | null = null, degraded?: string): CostBook {
  return buildCostBook({ tenantId, buildingId, degraded });
}

/** One rate of the book. Throws on an unknown key — a programming error, not a data error. */
export function rate(book: CostBook, key: string): Rate {
  const r = book.rates[key];
  if (!r) throw new Error(`Cost book has no rate "${key}"`);
  return r;
}

export function listRates(book: CostBook): Rate[] {
  const order = new Map(DEFAULT_RATES.map((d, i) => [d.key, i]));
  return Object.values(book.rates).sort((a, b) => (order.get(a.key) ?? 1e6) - (order.get(b.key) ?? 1e6) || a.key.localeCompare(b.key));
}

// ─── ranges ──────────────────────────────────────────────────────────────────

export const ZERO: Range = { low: 0, expected: 0, high: 0 };

/** A range from three figures in any order. */
export function range(low: number, expected: number, high: number): Range {
  const [a, b, c] = [low, expected, high].sort((x, y) => x - y);
  return { low: a, expected: b, high: c };
}

export const exact = (v: number): Range => ({ low: v, expected: v, high: v });

export function addRanges(...list: Range[]): Range {
  return list.reduce((sum, r) => ({ low: sum.low + r.low, expected: sum.expected + r.expected, high: sum.high + r.high }), ZERO);
}

/** a − b as a range: the least is a.low − b.high, the most a.high − b.low. */
export function subtractRanges(a: Range, b: Range): Range {
  return { low: a.low - b.high, expected: a.expected - b.expected, high: a.high - b.low };
}

/** Case by case (low with low, …), re-ordered: right when every factor is non-negative, and safe when one is negative. */
export function multiplyRanges(...list: Range[]): Range {
  const p = list.reduce((acc, r) => ({ low: acc.low * r.low, expected: acc.expected * r.expected, high: acc.high * r.high }), exact(1));
  return range(p.low, p.expected, p.high);
}

export const isZero = (r: Range) => r.low === 0 && r.expected === 0 && r.high === 0;

export function toMoney(r: Range, basis: readonly string[] = [], currency = CURRENCY): Money {
  return money(r.low, r.expected, r.high, currency, basis);
}

// ─── terms and lines ─────────────────────────────────────────────────────────

/** A rate of the book as a factor of a line. */
export function rateTerm(book: CostBook, key: string, label?: string): CostTerm {
  const r = rate(book, key);
  return { label: label ?? r.label, low: r.low, expected: r.value, high: r.high, unit: r.unit, origin: r.origin, id: r.id, key: r.key };
}

/** A quantity that is not from the book: a reading, a duration, an area of the building. */
export function quantity(label: string, value: number | Range, unit: string, origin: ValueOrigin): CostTerm {
  const r = typeof value === 'number' ? exact(value) : value;
  return { label, low: r.low, expected: r.expected, high: r.high, unit, origin };
}

const termRange = (t: CostTerm): Range => ({ low: t.low, expected: t.expected, high: t.high });

export interface LineArgs {
  id: string;
  group: CostGroup;
  label: string;
  quantity: CostTerm;
  rate: CostTerm;
  factors?: CostTerm[];
  uses?: CostTerm[];
  side?: CostLine['side'];
  note?: string;
}

/** A line whose amount is quantity × rate × every factor. */
export function line({ id, group, label, quantity: q, rate: r, factors = [], uses = [], side, note }: LineArgs): CostLine {
  return {
    id, group, label, quantity: q, rate: r, factors, uses,
    amount: multiplyRanges(termRange(q), termRange(r), ...factors.map(termRange)),
    ...(side ? { side } : {}),
    ...(note ? { note } : {}),
  };
}

export function lineTerms(l: CostLine): CostTerm[] {
  return [l.quantity, l.rate, ...l.factors, ...l.uses];
}

export function totalOf(lines: readonly CostLine[]): Range {
  return addRanges(...lines.map((l) => l.amount));
}

/** Ids of every tariff and assumption the lines rest on. */
export function basisOf(lines: readonly CostLine[]): string[] {
  const ids = new Set<string>();
  for (const l of lines) for (const t of lineTerms(l)) if (t.id) ids.add(t.id);
  return [...ids];
}

export function countOrigins(lines: readonly CostLine[]): Record<ValueOrigin, number> {
  const counts: Record<ValueOrigin, number> = { real: 0, configured: 0, generated: 0 };
  for (const l of lines) for (const t of lineTerms(l)) counts[t.origin]++;
  return counts;
}

/** One generated input is enough to mark the whole figure as including demo estimates. */
export function markOf(origins: Record<ValueOrigin, number>): EstimateMark {
  if (origins.generated > 0) return 'generated';
  if (origins.configured > 0) return 'configured';
  return origins.real > 0 ? 'real' : 'configured';
}

export function ratesUsed(book: CostBook, lines: readonly CostLine[]): Rate[] {
  const keys = new Set<string>();
  for (const l of lines) for (const t of lineTerms(l)) if (t.key) keys.add(t.key);
  return listRates(book).filter((r) => keys.has(r.key));
}

/** The parts of an estimate that follow from its lines. */
export function roundUp(book: CostBook, lines: readonly CostLine[]): Pick<CostEstimate, 'lines' | 'mark' | 'markLabel' | 'origins' | 'assumptionsUsed'> {
  const origins = countOrigins(lines);
  const mark = markOf(origins);
  return { lines: [...lines], mark, markLabel: MARK_LABEL[mark], origins, assumptionsUsed: ratesUsed(book, lines) };
}

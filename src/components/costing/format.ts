/**
 * How money is written in the costing UI. An estimate is never shown more
 * precisely than it is known: figures are rounded to about two significant
 * digits ("$870", "$1.2k", "$18k", "$1.1M").
 */
import type { Money } from '@/lib/platform';
import type { CostTerm, Range } from '@/lib/costing/types';

const trim = (s: string) => s.replace(/\.0$/, '');

/** "$870", "$1.2k", "$18k", "$1.1M"; cents only under $10; a minus sign for a saving turned cost. */
export function formatCompactAmount(amount: number): string {
  const sign = amount < 0 ? '−' : '';
  const v = Math.abs(amount);
  if (v === 0) return '$0';
  if (v < 0.005) return `${sign}<$0.01`;
  if (v < 10) return `${sign}$${v.toFixed(2)}`;
  if (v < 100) return `${sign}$${Math.round(v)}`;
  if (v < 1000) return `${sign}$${Math.round(v / 10) * 10}`;
  if (v < 9950) return `${sign}$${trim((v / 1000).toFixed(1))}k`;
  if (v < 999_500) return `${sign}$${Math.round(v / 1000)}k`;
  if (v < 9_950_000) return `${sign}$${trim((v / 1_000_000).toFixed(1))}M`;
  return `${sign}$${Math.round(v / 1_000_000)}M`;
}

/** "$1.2k – $3.4k", or one figure when the range collapses at display precision. */
export function formatCompactRange(m: Pick<Money, 'low' | 'high'>): string {
  const low = formatCompactAmount(m.low);
  const high = formatCompactAmount(m.high);
  return low === high ? low : `${low} – ${high}`;
}

/** The standard way to show an estimate: "$1.2k – $3.4k (expected $2.1k)". */
export function formatCompactMoney(m: Pick<Money, 'low' | 'expected' | 'high'>): string {
  const span = formatCompactRange(m);
  const expected = formatCompactAmount(m.expected);
  return span === expected ? span : `${span} (expected ${expected})`;
}

/**
 * A saving range whose low end is negative, said in plain words — the numbers
 * stay as they are next to it. Null when the range needs no explanation.
 *
 *   −$27k – $111k (expected $6.4k)
 *   → "Acting now could cost up to $27k more than waiting, or save up to $111k; expected saving $6.4k."
 */
export function plainSavingRange(m: Pick<Money, 'low' | 'expected' | 'high'>): string | null {
  if (!(m.low <= -0.005)) return null;
  const abs = (v: number) => formatCompactAmount(Math.abs(v));
  const expected = m.expected >= 0 ? `expected saving ${abs(m.expected)}` : `expected extra cost ${abs(m.expected)}`;
  if (m.high > 0) return `Acting now could cost up to ${abs(m.low)} more than waiting, or save up to ${abs(m.high)}; ${expected}.`;
  const span = abs(m.high) === abs(m.low) ? abs(m.low) : `${abs(m.high)} – ${abs(m.low)}`;
  return `Acting now is estimated to cost ${span} more than waiting; ${expected}.`;
}

/** A plain number with no more digits than it needs. */
export function formatNumber(v: number): string {
  const a = Math.abs(v);
  const digits = a === 0 ? 0 : a < 1 ? 4 : a < 10 ? 2 : a < 100 ? 1 : 0;
  return v.toLocaleString('en-US', { maximumFractionDigits: digits });
}

const collapsed = (r: Range) => formatNumber(r.low) === formatNumber(r.high);

/** "135 $/h (95–185)" — a term's expected value, its unit and its range. */
export function formatTerm(t: CostTerm): string {
  const money = t.unit.startsWith('$');
  const unit = money ? t.unit.slice(1) : ` ${t.unit}`;
  const one = (v: number) => (money ? `$${formatNumber(v)}` : formatNumber(v));
  const value = `${one(t.expected)}${unit}`.trim();
  return collapsed(t) ? value : `${value} (${one(t.low)}–${one(t.high)})`;
}

/** "60 %" from a probability. */
export function formatPercent(v: number): string {
  return `${Math.round(v * 100)} %`;
}

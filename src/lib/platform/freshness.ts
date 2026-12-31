/**
 * Freshness: "a value with its source and age". Pure.
 *
 * Every displayed value that comes from a feed should carry a `Freshness`, so
 * the UI can say how up to date it is and mark it when the source has gone quiet.
 */
import { z } from 'zod';
import { ValueOriginSchema } from './origin';

export const FreshnessSchema = z.object({
  /** When the value was observed at the source (ISO), or null if nothing has arrived yet. */
  observedAt: z.string().datetime({ offset: true }).nullable(),
  /** How often the source is expected to deliver, in seconds; null when there is no expectation. */
  expectedCadenceSeconds: z.number().positive().nullable(),
  origin: ValueOriginSchema,
});
export type Freshness = z.infer<typeof FreshnessSchema>;

export const FRESHNESS_STATUSES = ['fresh', 'late', 'stale', 'unknown'] as const;
export type FreshnessStatus = (typeof FRESHNESS_STATUSES)[number];

/** A value is `fresh` up to this many expected intervals old (one missed beat is tolerated)… */
export const LATE_AFTER_INTERVALS = 1.5;
/** …`late` up to this many, and `stale` beyond. */
export const STALE_AFTER_INTERVALS = 3;

type Clock = number | Date;
const ms = (t: Clock) => (t instanceof Date ? t.getTime() : t);

/** Age in seconds at `now`, or null when there is no (valid) observation. A future time counts as 0. */
export function ageSeconds(observedAt: string | null | undefined, now: Clock = Date.now()): number | null {
  if (!observedAt) return null;
  const t = Date.parse(observedAt);
  if (!Number.isFinite(t)) return null;
  return Math.max(0, (ms(now) - t) / 1000);
}

/**
 * fresh   — age ≤ 1.5 × expected cadence
 * late    — age ≤ 3 × expected cadence
 * stale   — older
 * unknown — nothing observed yet, or no expected cadence to compare against
 */
export function freshnessStatus(f: Pick<Freshness, 'observedAt' | 'expectedCadenceSeconds'>, now: Clock = Date.now()): FreshnessStatus {
  const age = ageSeconds(f.observedAt, now);
  const cadence = f.expectedCadenceSeconds;
  if (age === null || cadence == null || !Number.isFinite(cadence) || cadence <= 0) return 'unknown';
  if (age <= cadence * LATE_AFTER_INTERVALS) return 'fresh';
  if (age <= cadence * STALE_AFTER_INTERVALS) return 'late';
  return 'stale';
}

/** "just now", "3 min ago", "2 h ago", "5 days ago" — or "never". */
export function formatAge(observedAt: string | null | undefined, now: Clock = Date.now()): string {
  const age = ageSeconds(observedAt, now);
  if (age === null) return 'never';
  if (age < 60) return 'just now';
  const minutes = Math.floor(age / 60);
  if (minutes < 60) return `${minutes} min ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 48) return `${hours} h ago`;
  return `${Math.floor(hours / 24)} days ago`;
}

/** "updated 3 min ago"; "no data yet" when nothing has been observed. */
export function formatUpdated(observedAt: string | null | undefined, now: Clock = Date.now()): string {
  return ageSeconds(observedAt, now) === null ? 'no data yet' : `updated ${formatAge(observedAt, now)}`;
}

export interface FreshnessView {
  status: FreshnessStatus;
  ageSeconds: number | null;
  /** "updated 3 min ago" */
  label: string;
}

/** Status, age and label in one call — what a component needs to render a value's freshness. */
export function describeFreshness(f: Pick<Freshness, 'observedAt' | 'expectedCadenceSeconds'>, now: Clock = Date.now()): FreshnessView {
  return {
    status: freshnessStatus(f, now),
    ageSeconds: ageSeconds(f.observedAt, now),
    label: formatUpdated(f.observedAt, now),
  };
}

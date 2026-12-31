/**
 * The cost of an incident: its member alerts' estimates in one breakdown.
 * Coded against the platform `Incident` contract — it needs only the ids of
 * the member alerts — so it does not depend on the incidents feature. Pure.
 *
 * One crew attends an incident, so labour is counted once (the largest
 * call-out among the alerts), not once per alert.
 */
import type { BuildingConfig } from '@/lib/buildingSchema';
import type { Alert } from '@/lib/monitoring/types';
import type { Incident } from '@/lib/platform';
import { addRanges, basisOf, roundUp, toMoney, totalOf, ZERO } from './book';
import { estimateFaultCost } from './faults';
import type { CostBook, CostEstimate, CostLine, Range } from './types';

export type IncidentLike = Pick<Incident, 'alertIds'> & Partial<Pick<Incident, 'id' | 'buildingId' | 'title' | 'status'>>;

export interface IncidentCostContext {
  book: CostBook;
  building: BuildingConfig | null;
  /** The alerts of the building (at least the incident's own). */
  alerts: readonly Alert[];
  now: number;
  /** Sensors whose readings are real; every other sensor is generated test data. */
  realSensorIds?: readonly string[];
}

const moneyRange = (m: { low: number; expected: number; high: number } | undefined): Range =>
  m ? { low: m.low, expected: m.expected, high: m.high } : ZERO;

/**
 * The estimate to store on an incident (`Incident.costEstimate = estimate.money`)
 * and to show with it. Alert ids that are not among `alerts` are skipped and named in the notes.
 */
export function estimateIncidentCost(incident: IncidentLike, ctx: IncidentCostContext): CostEstimate {
  const byId = new Map(ctx.alerts.map((a) => [a.id, a]));
  const real = new Set(ctx.realSensorIds ?? []);
  const members = incident.alertIds.flatMap((id) => {
    const alert = byId.get(id);
    return alert ? [alert] : [];
  });
  const missing = incident.alertIds.length - members.length;

  const lines: CostLine[] = [];
  const labour: CostLine[] = [];
  const notes = new Set<string>();
  let perHour: Range = ZERO;
  let perDay: Range = ZERO;
  let hours = 0;
  let accruing = false;
  members.forEach((alert, i) => {
    const e = estimateFaultCost(alert, { book: ctx.book, building: ctx.building, now: ctx.now, readings: real.has(alert.sensorId) ? 'real' : 'test' });
    for (const l of e.lines) {
      const tagged = { ...l, id: `${i}:${l.id}`, label: members.length > 1 && l.group !== 'labour' ? `${alert.sensorName} — ${l.label}` : l.label };
      (l.group === 'labour' ? labour : lines).push(tagged);
    }
    for (const n of e.notes) notes.add(n);
    perHour = addRanges(perHour, moneyRange(e.perHour));
    perDay = addRanges(perDay, moneyRange(e.perDay));
    hours = Math.max(hours, e.hours ?? 0);
    accruing = accruing || !!e.accruing;
  });
  // One crew: the largest call-out.
  const crew = labour.sort((a, b) => b.amount.expected - a.amount.expected)[0];
  if (crew) lines.push(crew);
  if (labour.length > 1) notes.add('Labour is counted once for the incident (the largest call-out among its alerts).');
  if (missing > 0) notes.add(`${missing} alert${missing === 1 ? '' : 's'} of this incident could not be found and ${missing === 1 ? 'is' : 'are'} not counted.`);
  if (members.length === 0) notes.add('No alert of this incident could be found: nothing to estimate.');

  const basis = basisOf(lines);
  return {
    kind: 'incident',
    headline: accruing ? 'Cost so far' : 'Cost of this incident',
    money: toMoney(totalOf(lines), basis),
    accruing,
    hours,
    ...(accruing ? { perHour: toMoney(perHour, basis), perDay: toMoney(perDay, basis) } : {}),
    ...roundUp(ctx.book, lines),
    notes: [...notes],
  };
}

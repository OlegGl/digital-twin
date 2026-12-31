/**
 * (a) What a fault costs: so far, and for every further hour and day it runs.
 *
 * Three kinds of line, each quantity × rate:
 *   energy and water — what the fault wastes, from the reading's distance from
 *                      what the point should read (leak gallons, leak therms,
 *                      kW over expected, extra chiller energy);
 *   business impact  — downtime, spoilage and water damage from the cost
 *                      assumptions, scaled by the floor area the point watches
 *                      and how that space is used (building configuration);
 *   labour           — the call-out to fix it.
 * Parts are not counted here: what has to be replaced is not known until
 * someone has looked. Pure.
 */
import type { BuildingConfig } from '@/lib/buildingSchema';
import type { Alert, FaultType } from '@/lib/monitoring/types';
import type { ValueOrigin } from '@/lib/platform';
import { profileExpectedAt } from '@/lib/predict/expected';
import {
  basisOf, exact, line, quantity, range, rate, rateTerm, roundUp, toMoney, totalOf,
} from './book';
import { SPACE_USE_LABEL, locateSensor, type SensorSite } from './site';
import type { CostBook, CostEstimate, CostLine, Range } from './types';

const HOUR_MS = 3_600_000;
const GALLONS_PER_CCF = 748;
/** A fire watch is taken to start once a life-safety point has been out this long. */
export const FIRE_WATCH_AFTER_HOURS = 4;
/** Healthy panels peak at or below this share of their rating (docs/MONITORING_SCENARIOS.md). */
const HEALTHY_PEAK_SHARE = 0.75;

/** The parts of an alert the estimate reads — an `Alert` fits. */
export type FaultLike = Pick<Alert, 'faultType' | 'severity' | 'condition' | 'sensorId' | 'sensorName' | 'sensorType' | 'unit' | 'startedAt'> &
  Partial<Pick<Alert, 'id' | 'title' | 'clearedAt' | 'onsetAt' | 'currentValue' | 'threshold' | 'workflow'>>;

export interface FaultContext {
  book: CostBook;
  /** The building configuration; without it only energy and labour can be estimated. */
  building: BuildingConfig | null;
  /** Evaluation time, epoch ms. */
  now: number;
  /** Whether the point's readings are real or generated test data. Default: generated. */
  readings?: 'real' | 'test';
}

export interface FaultExcess {
  /** How far the reading is above what the point should read, in the point's unit (never negative). */
  value: number;
  expected: number | null;
  /** How the figure was obtained, for the breakdown. */
  how: string;
}

/** Hours a fault has run: from its start (or visible onset) to now, or to the moment it cleared. */
export function faultHours(alert: FaultLike, now: number): number {
  const start = new Date(alert.onsetAt ?? alert.startedAt).getTime();
  const end = alert.condition === 'cleared' && alert.clearedAt ? new Date(alert.clearedAt).getTime() : now;
  const hours = (end - start) / HOUR_MS;
  return Number.isFinite(hours) && hours > 0 ? hours : 0;
}

/**
 * How far the point is above what it should read. Expected comes from the
 * alert's own baseline when the rule has one, otherwise from the generated
 * fault-free profile of the point. While the fault is present the latest
 * reading is used; once it has cleared (the reading is normal again) the
 * smallest excess that alarms stands in — a deliberate under-estimate.
 */
export function faultExcess(alert: FaultLike, site: SensorSite | null, now: number, readings: 'real' | 'test' = 'test'): FaultExcess {
  const t = alert.threshold;
  let expected: number | null = t?.kind === 'baseline' && typeof t.expected === 'number' ? t.expected : null;
  let how = expected !== null ? 'against the same time yesterday' : '';
  if (expected === null && site && readings === 'test' && site.sensor.unit !== 'status') {
    expected = profileExpectedAt(site.sensor)(now).expected;
    how = 'against the point’s expected profile';
  }
  if (expected === null) return { value: 0, expected: null, how: 'no expected value is available for this point' };
  const cleared = alert.condition === 'cleared';
  const level = cleared || alert.currentValue == null ? (t && t.direction === 'above' ? t.value : null) : alert.currentValue;
  if (level === null) return { value: 0, expected, how };
  return {
    value: Math.max(0, level - expected),
    expected,
    how: cleared ? `${how}; the fault has cleared, so the smallest excess that alarms is used` : how,
  };
}

const LABOUR_TRADE: Record<FaultType, string> = {
  'hvac-zone-temp': 'HVAC technician call-out',
  'refrigeration-loss': 'Refrigeration technician call-out',
  'chiller-degradation': 'Chiller service call-out',
  'water-leak': 'Plumber call-out',
  'electrical-overload': 'Electrician call-out',
  'power-loss': 'Electrician call-out',
  'sensor-offline': 'Technician visit to the point',
  'fire-alarm': 'Fire-protection contractor call-out',
  'elevator-fault': 'Elevator mechanic call-out',
  'gas-leak': 'Gas fitter call-out',
};

export interface FaultLineOptions {
  /** Leave the labour line out (a consequence that already has its own labour line). */
  skipLabour?: boolean;
  /** Treat the excess as this figure instead of deriving it from the alert. */
  excess?: FaultExcess;
}

/**
 * The lines of a fault that has run for `hours` (a range: the low figure of a
 * line uses `hours.low`, the high figure `hours.high`). Every quantity grows
 * with the hours, or stays where it is.
 */
export function faultLines(alert: FaultLike, ctx: FaultContext, hours: Range, options: FaultLineOptions = {}): { lines: CostLine[]; notes: string[] } {
  const { book } = ctx;
  const site = locateSensor(ctx.building, alert.sensorId);
  const readings: ValueOrigin = ctx.readings === 'real' ? 'real' : 'generated';
  const excess = options.excess ?? faultExcess(alert, site, ctx.now, ctx.readings ?? 'test');
  const critical = alert.severity === 'critical';
  const lines: CostLine[] = [];
  const notes: string[] = [];
  const h = (factor = 1): Range => ({ low: hours.low * factor, expected: hours.expected * factor, high: hours.high * factor });
  const noSite = () => notes.push('The point is not in the building configuration, so no floor area or space use is known: business impact is not estimated.');

  /** Floor area × hours × the downtime rate of the space. */
  const downtime = (id: string, label: string, areaSqFt: number, use: SensorSite['use'], factors: CostLine['factors'] = [], note?: string) => {
    lines.push(line({
      id, group: 'business', label,
      quantity: quantity(`${Math.round(areaSqFt).toLocaleString('en-US')} sq ft of ${SPACE_USE_LABEL[use]} × hours`, h(areaSqFt / 1000), '1,000 sq ft·h', readings),
      rate: rateTerm(book, `downtime.${use}`),
      factors,
      uses: [quantity('Floor area the point watches', areaSqFt, 'sq ft', 'configured')],
      ...(note ? { note } : {}),
    }));
  };

  switch (alert.faultType) {
    case 'hvac-zone-temp': {
      if (!critical) notes.push('Within 5 °F of the limit: discomfort, but no loss of use is counted until the alert is critical.');
      else if (!site) noSite();
      else downtime('downtime', `${site.floor.name}: space out of comfort range`, site.affectedSqFt, site.use);
      notes.push('No energy waste is claimed for a zone out of range.');
      break;
    }
    case 'refrigeration-loss': {
      // Share of the stock lost: none before the first-loss time, all of it at the total-loss time.
      const first = rate(book, 'spoilage.hours-to-first-loss');
      const total = rate(book, 'spoilage.hours-to-total-loss');
      const share = (hrs: number, from: number, to: number) => Math.min(1, Math.max(0, (hrs - from) / Math.max(to - from, 0.01)));
      const lost = range(share(hours.low, first.high, total.high), share(hours.expected, first.value, total.value), share(hours.high, first.low, total.low));
      lines.push(line({
        id: 'spoilage', group: 'business', label: `${alert.sensorName}: stock lost to warming`,
        quantity: quantity('Share of the stock lost so far', lost, 'share', readings),
        rate: rateTerm(book, 'spoilage.case.value'),
        uses: [rateTerm(book, 'spoilage.hours-to-first-loss'), rateTerm(book, 'spoilage.hours-to-total-loss'), quantity('Hours of warming', hours, 'h', readings)],
        note: 'Nothing is lost at first; loss then grows evenly until all the stock is gone.',
      }));
      break;
    }
    case 'chiller-degradation': {
      if (excess.value > 0) {
        lines.push(line({
          id: 'chiller-energy', group: 'energy', label: 'Extra chiller electricity from the warmer supply',
          // The drift grew from nothing to its present size: half of it on average.
          quantity: quantity(`${(excess.value / 2).toFixed(1)} °F average drift × hours`, h(excess.value / 2), '°F·h', readings),
          rate: rateTerm(book, 'tariff.electricity.energy'),
          factors: [rateTerm(book, 'energy.chiller.kw'), rateTerm(book, 'energy.chiller.penalty')],
          note: `Drift measured ${excess.how}.`,
        }));
      }
      if (critical) {
        if (!site) noSite();
        else {
          downtime(
            'downtime', `${site.structure?.name ?? 'Building'}: cooling short`, site.structureAreaSqFt, site.structureUse,
            [rateTerm(book, 'impact.plant.share')],
          );
        }
      } else notes.push('Chilled water is still inside its limit: no loss of use is counted yet.');
      break;
    }
    case 'water-leak': {
      if (excess.value > 0) {
        const ccf = h((excess.value * 60) / GALLONS_PER_CCF);
        const what = `${excess.value.toFixed(1)} gal/min over expected × hours`;
        lines.push(line({ id: 'water', group: 'energy', label: 'Water lost', quantity: quantity(what, ccf, 'CCF', readings), rate: rateTerm(book, 'tariff.water'), note: `Excess measured ${excess.how}.` }));
        lines.push(line({ id: 'sewer', group: 'energy', label: 'Sewer charge on the water lost', quantity: quantity(what, ccf, 'CCF', readings), rate: rateTerm(book, 'tariff.sewer') }));
        // A burst (critical) spreads like a flowing sprinkler; a leak far more slowly.
        const spread = critical ? rate(book, 'damage.sprinkler.spread') : rate(book, 'damage.leak.spread');
        const perHour = critical ? 60 : 1;
        const cap = site ? site.floorAreaSqFt : Infinity;
        const wet = range(
          Math.min(cap, spread.low * perHour * hours.low), Math.min(cap, spread.value * perHour * hours.expected), Math.min(cap, spread.high * perHour * hours.high),
        );
        lines.push(line({
          id: 'water-damage', group: 'business', label: 'Water damage',
          quantity: quantity('Floor area wetted', wet, 'sq ft', readings),
          rate: rateTerm(book, 'damage.water.per-sqft'),
          uses: [
            rateTerm(book, critical ? 'damage.sprinkler.spread' : 'damage.leak.spread'),
            ...(site ? [quantity('Floor area (the most that is counted)', site.floorAreaSqFt, 'sq ft', 'configured')] : []),
          ],
          note: site ? `Capped at the area of ${site.floor.name}.` : undefined,
        }));
      } else notes.push(`Flow is not above what is expected (${excess.how}): no water loss or damage is counted.`);
      break;
    }
    case 'electrical-overload': {
      if (excess.value > 0) {
        lines.push(line({
          id: 'extra-energy', group: 'energy', label: 'Electricity drawn above expected',
          quantity: quantity(`${excess.value.toFixed(0)} kW over expected × hours`, h(excess.value), 'kWh', readings),
          rate: rateTerm(book, 'tariff.electricity.energy'),
          note: `Excess measured ${excess.how}.`,
        }));
      }
      const level = alert.condition === 'cleared' || alert.currentValue == null ? alert.threshold?.value ?? null : alert.currentValue;
      const overPeak = site && level !== null ? Math.max(0, level - HEALTHY_PEAK_SHARE * site.sensor.max) : 0;
      if (overPeak > 0 && hours.high >= 0.25) {
        lines.push(line({
          id: 'demand', group: 'energy', label: 'Demand charge if this sets the month’s peak',
          quantity: quantity('kW above the panel’s usual peak', overPeak, 'kW', readings),
          rate: rateTerm(book, 'tariff.electricity.demand'),
          factors: [rateTerm(book, 'energy.demand.coincidence')],
          note: 'Charged once for the month, not per hour.',
        }));
      }
      notes.push('No loss of use is counted while the breaker holds. If it trips, the cost is that of a power loss.');
      break;
    }
    case 'power-loss': {
      if (!site) noSite();
      else downtime('downtime', `${site.floor.name}: without power`, site.affectedSqFt, site.use);
      break;
    }
    case 'sensor-offline': {
      if (alert.sensorType === 'FIRE') {
        const watched = range(0, Math.max(0, hours.expected - FIRE_WATCH_AFTER_HOURS), hours.high);
        lines.push(line({
          id: 'fire-watch', group: 'business', label: 'Fire watch while the point is out of service',
          quantity: quantity(`Hours beyond the first ${FIRE_WATCH_AFTER_HOURS}`, watched, 'h', readings),
          rate: rateTerm(book, 'labour.firewatch.hourly'),
          note: 'The low figure assumes no fire watch is required; the high figure one from the first minute.',
        }));
      }
      notes.push('A point that is not reporting wastes nothing itself; the cost is the visit, and whatever goes unseen meanwhile (not estimated).');
      break;
    }
    case 'fire-alarm': {
      const spread = rate(book, 'damage.sprinkler.spread');
      const cap = site ? site.floorAreaSqFt : Infinity;
      const wet = range(
        Math.min(cap, spread.low * 60 * hours.low), Math.min(cap, spread.value * 60 * hours.expected), Math.min(cap, spread.high * 60 * hours.high),
      );
      lines.push(line({
        id: 'water-damage', group: 'business', label: 'Water damage if a sprinkler is flowing',
        quantity: quantity('Floor area wetted', wet, 'sq ft', readings),
        rate: rateTerm(book, 'damage.water.per-sqft'),
        factors: [rateTerm(book, 'damage.sprinkler.real-flow')],
        uses: [rateTerm(book, 'damage.sprinkler.spread'), ...(site ? [quantity('Floor area (the most that is counted)', site.floorAreaSqFt, 'sq ft', 'configured')] : [])],
        note: `A flow switch does not say whether water is flowing: the damage is weighted by that chance.${site ? ` Capped at the area of ${site.floor.name}.` : ''}`,
      }));
      notes.push('Fire damage, injury and the fire department’s response are not estimated.');
      break;
    }
    case 'elevator-fault': {
      lines.push(line({
        id: 'downtime', group: 'business', label: `${alert.sensorName}: car out of service`,
        quantity: quantity('Hours out of service', hours, 'h', readings),
        rate: rateTerm(book, 'downtime.elevator'),
      }));
      break;
    }
    case 'gas-leak': {
      if (excess.value > 0) {
        lines.push(line({
          id: 'gas', group: 'energy', label: 'Gas lost',
          quantity: quantity(`${excess.value.toFixed(1)} therms/h over expected × hours`, h(excess.value), 'therms', readings),
          rate: rateTerm(book, 'tariff.gas'),
          note: `Excess measured ${excess.how}.`,
        }));
      } else notes.push(`Flow is not above what is expected (${excess.how}): no gas loss is counted.`);
      if (critical) {
        if (!site) noSite();
        else downtime('downtime', `${site.floor.name}: area closed while the line is shut`, site.affectedSqFt, site.use);
      }
      notes.push('Injury, fire and evacuation are not estimated.');
      break;
    }
    default:
      notes.push('No cost model for this kind of fault: only the call-out is counted.');
  }

  if (!options.skipLabour) {
    lines.push(line({
      id: 'labour', group: 'labour', label: LABOUR_TRADE[alert.faultType] ?? 'Technician call-out',
      quantity: rateTerm(book, alert.faultType === 'sensor-offline' ? 'labour.minor.hours' : 'labour.callout.hours'),
      rate: rateTerm(book, 'labour.technician.hourly'),
      factors: critical ? [rateTerm(book, 'labour.emergency.multiplier')] : [],
      note: critical ? 'Critical: an emergency call-out.' : undefined,
    }));
  }
  return { lines, notes };
}

/** What `more` further hours of the fault add: the increase of every line but labour, as a range. */
function increment(alert: FaultLike, ctx: FaultContext, hours: number, more: number, basis: string[]) {
  const at = (hrs: number) => totalOf(faultLines(alert, ctx, exact(hrs), { skipLabour: true }).lines);
  const a = at(hours);
  const b = at(hours + more);
  // Low, expected and high cases each on their own; re-ordered, because a case that has
  // already reached its cap adds nothing more while a slower case is still growing.
  const r = range(Math.max(0, b.low - a.low), Math.max(0, b.expected - a.expected), Math.max(0, b.high - a.high));
  return toMoney(r, basis);
}

/**
 * The cost of one fault: so far, and what the next hour and the next day add
 * while it continues.
 */
export function estimateFaultCost(alert: FaultLike, ctx: FaultContext): CostEstimate {
  const hours = faultHours(alert, ctx.now);
  const { lines, notes } = faultLines(alert, ctx, exact(hours));
  const basis = basisOf(lines);
  const accruing = alert.condition !== 'cleared';
  const estimate: CostEstimate = {
    kind: 'fault',
    headline: accruing ? 'Cost so far' : 'Cost of this fault',
    money: toMoney(totalOf(lines), basis),
    accruing,
    hours,
    ...roundUp(ctx.book, lines),
    notes: [
      ...notes,
      'Parts are not included: what needs replacing is not known until someone has looked.',
      ...(accruing ? [] : ['The fault has cleared: nothing more is accruing.']),
    ],
  };
  if (accruing) {
    estimate.perHour = increment(alert, ctx, hours, 1, basis);
    estimate.perDay = increment(alert, ctx, hours, 24, basis);
  }
  return estimate;
}

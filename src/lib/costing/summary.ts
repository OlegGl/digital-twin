/**
 * (d) The money view of a building over a period: what its faults have cost,
 * what catching them early is estimated to have avoided, modelled against
 * reported energy, and emissions. Insurance, credits and a carbon price are
 * listed as possible upside and never totalled. Pure.
 */
import type { BuildingConfig } from '@/lib/buildingSchema';
import type { Alert } from '@/lib/monitoring/types';
import type { Money } from '@/lib/platform';
import { addRanges, exact, listRates, markOf, multiplyRanges, rate, toMoney, totalOf, ZERO } from './book';
import { energyBaseline, type EnergyBaseline, type EnergyBaselineArgs } from './baseline';
import { POSSIBLE_UPSIDE } from './defaults';
import { estimateFaultCost, faultHours, faultLines } from './faults';
import { MARK_LABEL, type CostBook, type EstimateMark, type Range, type Rate, type UpsideItem } from './types';

const DAY_MS = 86_400_000;

export interface SummaryArgs {
  buildingId: string;
  building: BuildingConfig | null;
  /** Every alert known for the building, open and resolved. */
  alerts: readonly Alert[];
  book: CostBook;
  now: number;
  /** Length of the period, ending now. */
  days: number;
  realSensorIds?: readonly string[];
  /** The model's check against the reported year, when the building has a behaviour model. */
  validation?: EnergyBaselineArgs['validation'] | null;
}

export interface FaultCostItem {
  alertId: string;
  title: string;
  sensorName: string;
  faultType: Alert['faultType'];
  severity: Alert['severity'];
  accruing: boolean;
  resolved: boolean;
  money: Money;
}

export interface EmissionsSummary {
  /** Tonnes CO2e of the expected (modelled) energy over the period. */
  expectedTonnes: Range | null;
  /** Tonnes CO2e of the reported energy over the period. */
  actualTonnes: Range | null;
  /** Set only when a carbon price above zero is configured. Never part of a total. */
  carbonCost: Money | null;
  note: string;
}

export interface CostSummary {
  buildingId: string;
  days: number;
  from: string;
  to: string;
  faults: {
    /** Faults that started in the period or were still present in it. */
    count: number;
    /** Of those, still accruing. */
    active: number;
    /** Cost so far of all of them. */
    money: Money;
    /** What one more day of the faults still present adds. */
    perDay: Money;
    items: FaultCostItem[];
  };
  avoided: {
    /** Faults that have cleared or been resolved. */
    count: number;
    /** Estimate: what they would have added had they run on undetected. */
    money: Money;
    method: string;
  };
  energy: EnergyBaseline | null;
  emissions: EmissionsSummary;
  /** Possible upside — not included in any total. */
  upside: UpsideItem[];
  mark: EstimateMark;
  markLabel: string;
  assumptionsUsed: Rate[];
  degraded?: string;
}

const asRange = (m: Money): Range => ({ low: m.low, expected: m.expected, high: m.high });

function tonnes(book: CostBook, kwh: number | null, therms: number | null): Range | null {
  if (kwh === null && therms === null) return null;
  const e = rate(book, 'emissions.electricity');
  const g = rate(book, 'emissions.gas');
  const kg = addRanges(
    multiplyRanges(exact(kwh ?? 0), { low: e.low, expected: e.value, high: e.high }),
    multiplyRanges(exact(therms ?? 0), { low: g.low, expected: g.value, high: g.high }),
  );
  return { low: kg.low / 1000, expected: kg.expected / 1000, high: kg.high / 1000 };
}

export function summariseCosts({ buildingId, building, alerts, book, now, days, realSensorIds = [], validation }: SummaryArgs): CostSummary {
  const from = now - days * DAY_MS;
  const real = new Set(realSensorIds);
  const inPeriod = alerts.filter((a) => {
    const started = new Date(a.startedAt).getTime();
    const ended = a.condition === 'cleared' && a.clearedAt ? new Date(a.clearedAt).getTime() : now;
    return started <= now && ended >= from;
  });

  const used = new Set<string>();
  const basis = new Set<string>();
  let generated = 0;
  let configured = 0;
  let realCount = 0;
  let total: Range = ZERO;
  let perDay: Range = ZERO;
  let avoided: Range = ZERO;
  let active = 0;
  let avoidedCount = 0;
  const items: FaultCostItem[] = [];
  const undetected = rate(book, 'avoided.undetected.hours');

  for (const alert of inPeriod) {
    const ctx = { book, building, now, readings: real.has(alert.sensorId) ? ('real' as const) : ('test' as const) };
    const e = estimateFaultCost(alert, ctx);
    total = addRanges(total, asRange(e.money));
    for (const id of e.money.basis) basis.add(id);
    for (const r of e.assumptionsUsed) used.add(r.key);
    generated += e.origins.generated;
    configured += e.origins.configured;
    realCount += e.origins.real;
    if (e.accruing) {
      active++;
      if (e.perDay) perDay = addRanges(perDay, asRange(e.perDay));
    }
    const resolved = alert.workflow === 'resolved';
    if (!e.accruing || resolved) {
      // What it would have added had it run on for the assumed undetected time.
      const hours = faultHours(alert, now);
      const still = { ...alert, condition: 'active' as const, clearedAt: undefined };
      const at = (extra: number) => totalOf(faultLines(still, ctx, exact(hours + extra), { skipLabour: true }).lines);
      const base = at(0);
      const more = { low: at(undetected.low), expected: at(undetected.value), high: at(undetected.high) };
      avoided = addRanges(avoided, {
        low: Math.max(0, more.low.low - base.low),
        expected: Math.max(0, more.expected.expected - base.expected),
        high: Math.max(0, more.high.high - base.high),
      });
      avoidedCount++;
      used.add(undetected.key);
      basis.add(undetected.id);
    }
    items.push({
      alertId: alert.id,
      title: alert.title,
      sensorName: alert.sensorName,
      faultType: alert.faultType,
      severity: alert.severity,
      accruing: !!e.accruing,
      resolved,
      money: e.money,
    });
  }
  items.sort((a, b) => b.money.expected - a.money.expected);

  const energy = validation && validation.status === 'ok' ? energyBaseline({ validation, days, book }) : null;
  if (energy) {
    for (const r of energy.assumptionsUsed) used.add(r.key);
    generated++; // the modelled side is always a demo estimate
  }
  const carbon = rate(book, 'tariff.carbon');
  const expectedTonnes = energy ? tonnes(book, energy.expected.electricityKwh, energy.expected.gasTherms) : null;
  const actualTonnes = energy ? tonnes(book, energy.actual.electricityKwh, energy.actual.gasTherms) : null;
  const priced = actualTonnes ?? expectedTonnes;
  if (energy) {
    used.add('emissions.electricity');
    used.add('emissions.gas');
  }

  const origins = { generated, configured, real: realCount };
  const mark = markOf(origins);
  const ids = [...basis];
  return {
    buildingId,
    days,
    from: new Date(from).toISOString(),
    to: new Date(now).toISOString(),
    faults: { count: inPeriod.length, active, money: toMoney(total, ids), perDay: toMoney(perDay, ids), items },
    avoided: {
      count: avoidedCount,
      money: toMoney(avoided, ids),
      method: `Estimate: for each fault that has cleared or been resolved, what it would have added had it run on for another ${undetected.value} h (range ${undetected.low}–${undetected.high} h) without being noticed. Labour is left out — the repair was needed either way.`,
    },
    energy,
    emissions: {
      expectedTonnes,
      actualTonnes,
      carbonCost: carbon.value > 0 && priced
        ? toMoney(multiplyRanges(priced, { low: carbon.low, expected: carbon.value, high: carbon.high }), [carbon.id])
        : null,
      note: carbon.value > 0
        ? 'Carbon cost at the configured price — shown for reference, not included in any total.'
        : 'No carbon price is set: the carbon cost is not included.',
    },
    upside: POSSIBLE_UPSIDE.map((u) => ({ ...u })),
    mark,
    markLabel: MARK_LABEL[mark],
    assumptionsUsed: listRates(book).filter((r) => used.has(r.key)),
    ...(book.degraded ? { degraded: book.degraded } : {}),
  };
}

/**
 * (b) An early warning in dollars: what the problem is expected to cost if it
 * is ignored (probability × consequence) against the cost of acting now
 * (planned labour and parts). The difference is the expected saving from
 * acting now — a range that can be negative: sometimes acting early does not
 * pay, and the figure says so. Pure.
 */
import type { BuildingConfig } from '@/lib/buildingSchema';
import type { FaultType } from '@/lib/monitoring/types';
import type { Prediction } from '@/lib/predict/types';
import { basisOf, line, rate, rateTerm, roundUp, subtractRanges, toMoney, totalOf } from './book';
import { faultLines, type FaultLike } from './faults';
import type { CostBook, CostEstimate, CostLine, Range } from './types';

/** The parts of an early warning the estimate reads — a `Prediction` fits. */
export type PredictionLike = Pick<Prediction, 'sensorId' | 'sensorName' | 'sensorType' | 'unit' | 'kind' | 'residual'> &
  Partial<Pick<Prediction, 'etaHours' | 'confidence' | 'origin' | 'limit'>>;

export interface PredictionContext {
  book: CostBook;
  building: BuildingConfig | null;
  now: number;
}

/** The fault an early warning on this point would turn into. */
export function likelyFault(p: PredictionLike, building: BuildingConfig | null): FaultType {
  const type = String(p.sensorType);
  if (type === 'HVAC') {
    let role: string | undefined;
    for (const floor of building?.floors ?? []) {
      const s = floor.sensors.find((x) => x.id === p.sensorId);
      if (s) role = s.role;
    }
    if (role === 'cold-storage') return 'refrigeration-loss';
    if (role === 'chilled-water') return 'chiller-degradation';
    return 'hvac-zone-temp';
  }
  if (type === 'WATER') return 'water-leak';
  if (type === 'ELECTRICAL') return p.kind === 'drifting-down' ? 'power-loss' : 'electrical-overload';
  if (type === 'GAS') return 'gas-leak';
  if (type === 'ELEVATOR') return 'elevator-fault';
  if (type === 'FIRE') return 'fire-alarm';
  return 'sensor-offline';
}

/** The equipment class whose replacement cost stands behind a fault. */
export function equipmentKey(fault: FaultType, sensorName: string): string {
  switch (fault) {
    case 'hvac-zone-temp':
      if (/boiler/i.test(sensorName)) return 'equipment.boiler';
      if (/pump|loop|condenser/i.test(sensorName)) return 'equipment.pump';
      return 'equipment.heat-pump';
    case 'refrigeration-loss': return 'equipment.compressor-rack';
    case 'chiller-degradation': return 'equipment.chiller';
    case 'water-leak': return 'equipment.plumbing-repair';
    case 'electrical-overload':
    case 'power-loss': return 'equipment.panel-breaker';
    case 'fire-alarm': return 'equipment.sprinkler-repair';
    case 'elevator-fault': return 'equipment.elevator-repair';
    case 'gas-leak': return 'equipment.gas-repair';
    default: return 'equipment.sensor';
  }
}

const withSide = (lines: CostLine[], side: CostLine['side'], extraFactors: CostLine['factors'] = []): CostLine[] =>
  lines.map((l) => {
    const factors = [...l.factors, ...extraFactors];
    const amount = extraFactors.reduce<Range>(
      (a, f) => ({ low: a.low * f.low, expected: a.expected * f.expected, high: a.high * f.high }), l.amount,
    );
    return { ...l, id: `${side}:${l.id}`, side, factors, amount };
  });

/**
 * "If ignored" against "act now" for one early warning.
 *
 * If ignored: the fault this point would turn into, running for the assumed
 * time to repair, with an emergency call-out and failure parts — all times the
 * probability that it happens. Act now: a planned call-out and planned parts.
 */
export function estimatePredictionCost(prediction: PredictionLike, ctx: PredictionContext): CostEstimate {
  const { book } = ctx;
  const fault = likelyFault(prediction, ctx.building);
  const outage = rate(book, 'repair.outage.hours');
  const hours: Range = { low: outage.low, expected: outage.value, high: outage.high };
  // A power loss needs no excess; the others continue at the present deviation.
  const excessValue = fault === 'power-loss' ? 0 : Math.max(0, prediction.kind === 'drifting-down' ? -prediction.residual : prediction.residual);
  const hypothetical: FaultLike = {
    faultType: fault,
    severity: 'critical',
    condition: 'active',
    sensorId: prediction.sensorId,
    sensorName: prediction.sensorName,
    sensorType: prediction.sensorType,
    unit: prediction.unit,
    startedAt: new Date(ctx.now).toISOString(),
    currentValue: prediction.limit?.value ?? null,
  };
  const failed = faultLines(
    hypothetical,
    { book, building: ctx.building, now: ctx.now, readings: prediction.origin === 'real' ? 'real' : 'test' },
    hours,
    { excess: { value: excessValue, expected: null, how: 'continuing at the present distance from expected' } },
  );
  const equipment = equipmentKey(fault, prediction.sensorName);
  const failureParts = line({
    id: 'failure-parts', group: 'parts', label: 'Parts after a failure',
    quantity: rateTerm(book, 'parts.failure.share'),
    rate: rateTerm(book, equipment),
  });

  const probability = rateTerm(book, `prob.${fault}`);
  const projected = prediction.etaHours !== undefined;
  const chance = projected ? [probability] : [probability, rateTerm(book, 'prob.no-projection.factor')];
  const repairHours = rateTerm(book, 'repair.outage.hours');
  const ifIgnoredLines = withSide([...failed.lines, failureParts], 'if-ignored', chance).map((l) => ({ ...l, uses: [...l.uses, repairHours] }));

  const actNowLines = withSide([
    line({
      id: 'planned-labour', group: 'labour', label: 'Planned call-out',
      quantity: rateTerm(book, 'labour.callout.hours'),
      rate: rateTerm(book, 'labour.technician.hourly'),
      note: 'Booked in working hours: no emergency multiplier.',
    }),
    line({
      id: 'planned-parts', group: 'parts', label: 'Planned parts or service',
      quantity: rateTerm(book, 'parts.planned.share'),
      rate: rateTerm(book, equipment),
    }),
  ], 'act-now');

  const lines = [...ifIgnoredLines, ...actNowLines];
  const basis = basisOf(lines);
  const ifIgnored = totalOf(ifIgnoredLines);
  const actNow = totalOf(actNowLines);
  const combined = chance.reduce<Range>((a, f) => ({ low: a.low * f.low, expected: a.expected * f.expected, high: a.high * f.high }), { low: 1, expected: 1, high: 1 });

  return {
    kind: 'prediction',
    headline: 'Expected saving from acting now',
    money: toMoney(subtractRanges(ifIgnored, actNow), basis),
    ifIgnored: toMoney(ifIgnored, basis),
    actNow: toMoney(actNow, basis),
    probability: { ...probability, label: 'Chance it fails if ignored', low: combined.low, expected: combined.expected, high: combined.high },
    hours: hours.expected,
    ...roundUp(book, lines),
    notes: [
      ...failed.notes,
      `If ignored = the chance of failure × what the failure would cost (a ${outage.value} h outage, range ${outage.low}–${outage.high} h, an emergency call-out and parts).`,
      ...(projected ? [] : ['No limit crossing is projected, so the chance of failure is reduced.']),
      'The saving is “if ignored” minus “act now”. Its low end sets the cheapest failure against the dearest repair, so it can be negative: acting early does not always pay.',
      'The probability is an assumption, not a measured failure rate.',
    ],
  };
}

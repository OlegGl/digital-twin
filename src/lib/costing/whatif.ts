/**
 * (c) A what-if scenario in dollars, against its baseline: the change in
 * electricity, in billed demand and in gas at the cost book's tariffs, and
 * the business impact of any heating or cooling the plant could not deliver.
 *
 * `src/lib/whatif` keeps its own rough `costUsd` (two flat prices, no range);
 * this is the tariff-table path beside it and changes nothing there. Pure.
 */
import type { BuildingConfig } from '@/lib/buildingSchema';
import type { WhatIfResponse } from '@/lib/whatif/types';
import { addRanges, basisOf, line, multiplyRanges, quantity, rate, rateTerm, roundUp, toMoney, totalOf, exact } from './book';
import { SPACE_USE_LABEL, dominantUse } from './site';
import type { CostBook, CostEstimate, CostLine, Range } from './types';

/** The parts of a what-if response the estimate reads — a `WhatIfResponse` fits. */
export type WhatIfLike = Pick<WhatIfResponse, 'comparison' | 'hours'> & Partial<Pick<WhatIfResponse, 'structures'>>;

export interface WhatIfCostContext {
  book: CostBook;
  building: BuildingConfig | null;
}

function energyCost(book: CostBook, kwh: number, therms: number): { range: Range; basis: string[] } {
  const e = rate(book, 'tariff.electricity.energy');
  const g = rate(book, 'tariff.gas');
  const range = addRanges(
    multiplyRanges(exact(kwh), { low: e.low, expected: e.value, high: e.high }),
    multiplyRanges(exact(therms), { low: g.low, expected: g.value, high: g.high }),
  );
  return { range, basis: [e.id, g.id] };
}

/** Scenario minus baseline over the run's horizon. Negative = the scenario costs less. */
export function estimateWhatIfCost(result: WhatIfLike, ctx: WhatIfCostContext): CostEstimate {
  const { book } = ctx;
  const { comparison } = result;
  const { baseline, scenario, delta } = comparison;
  const lines: CostLine[] = [];
  const notes: string[] = [];
  // Every quantity here is modelled from generated schedules: a demo estimate whatever the tariffs are.
  const modelled = 'generated' as const;

  if (!comparison.identical) {
    if (Math.abs(delta.electricityKwh) > 1e-6) {
      lines.push(line({
        id: 'electricity', group: 'energy', label: 'Electricity, scenario minus baseline',
        quantity: quantity(`Over ${result.hours} h`, delta.electricityKwh, 'kWh', modelled),
        rate: rateTerm(book, 'tariff.electricity.energy'),
      }));
    }
    if (delta.peakKw > 1e-6) {
      lines.push(line({
        id: 'demand', group: 'energy', label: 'Demand charge if the higher peak sets the month’s bill',
        quantity: quantity('Peak demand above the baseline’s', delta.peakKw, 'kW', modelled),
        rate: rateTerm(book, 'tariff.electricity.demand'),
        factors: [rateTerm(book, 'energy.demand.coincidence')],
        note: 'Charged once for the month.',
      }));
    } else if (delta.peakKw < -1e-6) {
      notes.push('The scenario’s peak is lower, but a lower peak over this horizon does not lower the month’s billed demand, so no demand saving is counted.');
    }
    if (Math.abs(delta.gasTherms) > 1e-6) {
      lines.push(line({
        id: 'gas', group: 'energy', label: 'Gas, scenario minus baseline',
        quantity: quantity(`Over ${result.hours} h`, delta.gasTherms, 'therms', modelled),
        rate: rateTerm(book, 'tariff.gas'),
      }));
    }

    // Unmet heating or cooling: part of the served space cannot be used for those hours.
    const names = new Map((result.structures ?? []).map((s) => [s.id, s.name]));
    for (const a of comparison.affected) {
      const hours = a.mode === 'heating'
        ? scenario.unmetHeating.hours - baseline.unmetHeating.hours
        : scenario.unmetCooling.hours - baseline.unmetCooling.hours;
      if (!(hours > 0)) continue;
      if (!ctx.building) {
        notes.push('The building configuration is not available, so the impact of unmet load is not estimated.');
        break;
      }
      const { use, areaSqFt } = dominantUse(ctx.building, a.id);
      if (!(areaSqFt > 0)) continue;
      const name = names.get(a.id) ?? a.name;
      lines.push(line({
        id: `unmet-${a.mode}-${a.id}`, group: 'business', label: `${name}: ${a.mode} falls short`,
        quantity: quantity(`${Math.round(areaSqFt).toLocaleString('en-US')} sq ft of ${SPACE_USE_LABEL[use]} × ${hours.toFixed(1)} h short`, (areaSqFt / 1000) * hours, '1,000 sq ft·h', modelled),
        rate: rateTerm(book, `downtime.${use}`),
        factors: [rateTerm(book, 'impact.plant.share')],
        uses: [quantity('Floor area of the structure', areaSqFt, 'sq ft', 'configured')],
      }));
    }
  } else {
    notes.push('The scenario equals the baseline: no difference in cost.');
  }

  const base = energyCost(book, baseline.electricityKwh, baseline.gasTherms);
  const scen = energyCost(book, scenario.electricityKwh, scenario.gasTherms);
  const basis = [...new Set([...basisOf(lines), ...base.basis])];
  return {
    kind: 'whatif',
    headline: `Cost of the scenario against the baseline, next ${result.hours} h`,
    money: toMoney(totalOf(lines), basis),
    hours: result.hours,
    baselineCost: toMoney(base.range, base.basis),
    scenarioCost: toMoney(scen.range, scen.basis),
    ...roundUp(book, lines),
    // The runs themselves are modelled, so the figure is a demo estimate even with no line.
    ...(lines.length === 0 ? { mark: 'generated' as const, markLabel: 'Includes demo estimates' } : {}),
    notes: [
      ...notes,
      'Both runs are modelled, not measured: the quantities are simulation results.',
      'Energy is priced at the flat tariff; time-of-use bands and fixed charges are left out.',
    ],
  };
}

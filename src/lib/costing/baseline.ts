/**
 * Expected-versus-actual energy for a period — the stated method behind any
 * savings claim.
 *
 *   expected = the behaviour model's typical year, scaled to the floor area
 *              the city's record covers, × days / 365        (modelled)
 *   actual   = the latest year the block reported to the city × days / 365 (real)
 *
 * Limits, which the result carries as text: the model runs a typical year on a
 * generated climate while the report is one actual year; a yearly total says
 * nothing about which days the energy was used, so a period is a pro-rata
 * share, not a measurement of that period; the report may not cover every
 * meter. It shows whether the model is plausible — it is not metered savings.
 * Measured savings need interval meter data. Pure.
 */
import type { ValidationResult } from '@/lib/model/types';
import type { Money } from '@/lib/platform';
import { line, quantity, rateTerm, roundUp, toMoney, totalOf } from './book';
import type { CostBook, CostLine, EstimateMark, Rate } from './types';

export interface EnergyBaselineArgs {
  /** The model's check against the reported year (`ModelResponse.validation`). */
  validation: Pick<ValidationResult, 'status' | 'reportedYear' | 'electricityKwh' | 'gasTherms' | 'areaScale'>;
  /** Length of the period in days. */
  days: number;
  book: CostBook;
}

export interface EnergySide {
  electricityKwh: number | null;
  gasTherms: number | null;
  cost: Money | null;
  lines: CostLine[];
}

export interface EnergyBaseline {
  days: number;
  reportedYear: number | null;
  /** Modelled typical year, pro rata. */
  expected: EnergySide;
  /** Reported year, pro rata. Figures are null when the city published none. */
  actual: EnergySide;
  /** actual − expected: positive = the block used more than the model expects. Null without a reported year. */
  difference: Money | null;
  mark: EstimateMark;
  markLabel: string;
  assumptionsUsed: Rate[];
  method: string;
  limits: string[];
}

function side(book: CostBook, which: 'expected' | 'actual', kwh: number | null, therms: number | null): EnergySide {
  const origin = which === 'expected' ? 'generated' : 'real';
  const word = which === 'expected' ? 'modelled' : 'reported';
  const lines: CostLine[] = [];
  if (kwh !== null) {
    lines.push(line({
      id: `${which}-electricity`, group: 'energy', label: `Electricity, ${word}`,
      quantity: quantity(`Pro rata from the ${word} year`, kwh, 'kWh', origin), rate: rateTerm(book, 'tariff.electricity.energy'),
    }));
  }
  if (therms !== null) {
    lines.push(line({
      id: `${which}-gas`, group: 'energy', label: `Gas, ${word}`,
      quantity: quantity(`Pro rata from the ${word} year`, therms, 'therms', origin), rate: rateTerm(book, 'tariff.gas'),
    }));
  }
  return {
    electricityKwh: kwh,
    gasTherms: therms,
    cost: lines.length ? toMoney(totalOf(lines), lines.flatMap((l) => (l.rate.id ? [l.rate.id] : []))) : null,
    lines,
  };
}

export function energyBaseline({ validation, days, book }: EnergyBaselineArgs): EnergyBaseline {
  const share = Math.max(0, days) / 365;
  const scale = (v: number | null) => (v === null ? null : v * share);
  const expected = side(book, 'expected', scale(validation.electricityKwh.model), scale(validation.gasTherms.model));
  const actual = side(book, 'actual', scale(validation.electricityKwh.reported), scale(validation.gasTherms.reported));
  // Compare like with like — only the fuels the report covers — and price the
  // DIFFERENCE in energy, so the tariff's own uncertainty is not counted twice.
  const dKwh = validation.electricityKwh.reported === null ? null : scale(validation.electricityKwh.reported - validation.electricityKwh.model);
  const dTherms = validation.gasTherms.reported === null ? null : scale(validation.gasTherms.reported - validation.gasTherms.model);
  const gap = side(book, 'actual', dKwh, dTherms);
  const difference = gap.cost;
  const all = [...expected.lines, ...actual.lines];
  const { mark, markLabel, assumptionsUsed } = roundUp(book, all);
  return {
    days,
    reportedYear: validation.reportedYear,
    expected,
    actual,
    difference,
    mark,
    markLabel,
    assumptionsUsed,
    method: `Expected = the model’s typical year scaled to the reported floor area × ${days} / 365 days. Actual = the ${validation.reportedYear ?? 'latest'} year reported to the city × ${days} / 365 days. Both priced at the cost book’s flat tariffs.`,
    limits: [
      'A yearly total pro rata: it does not know which days the energy was used, so it is not a measurement of this period.',
      'The model runs a typical year on a generated climate; the report is one actual year.',
      'The report may not cover every meter on the block.',
      'This shows the model is plausible. It is not metered savings — those need interval meter data.',
    ],
  };
}

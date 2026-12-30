/**
 * The model's honesty check: a typical year, driven by the generated Seattle
 * climate, against the electricity and gas the block reports to the city.
 */
import { buildInputs } from './inputs';
import { simulate } from './simulate';
import type { AnnualTotals, PlantParams, ReportedYear, SimulateOptions, ValidationLine, ValidationResult } from './types';

/** The model is expected to land this close to the reported year, in percent. */
export const VALIDATION_TOLERANCE_PCT = 25;

/** A year that is not a leap year, starting at midnight Pacific Standard Time on 1 January. */
const TYPICAL_YEAR_START = Date.UTC(2025, 0, 1, 8);
const TYPICAL_YEAR_HOURS = 8760;

/** Totals of one typical year: generated climate, generated schedules, the plant as given. */
export function typicalYear(plant: PlantParams, options: SimulateOptions = {}): AnnualTotals {
  const inputs = buildInputs({ fromMs: TYPICAL_YEAR_START, toMs: TYPICAL_YEAR_START + TYPICAL_YEAR_HOURS * 3_600_000 - 1, weather: null });
  const run = simulate(plant, inputs, options);
  const dtH = run.stepMinutes / 60;
  const totals: AnnualTotals = {
    hours: run.steps.length * dtH,
    electricityKwh: 0, gasTherms: 0, boilerGasTherms: 0, hotWaterGasTherms: 0,
    heatingKbtu: 0, coolingKbtu: 0, heatRejectedKbtu: 0,
    electricityKwhByStructure: Object.fromEntries(plant.structures.map((s) => [s.id, 0])),
    plantKwh: 0,
    meanOutdoorF: 0,
  };
  let tempSum = 0;
  for (const step of run.steps) {
    totals.electricityKwh += step.electricKw * dtH;
    totals.gasTherms += step.gasThermsH * dtH;
    totals.boilerGasTherms += step.boilerGasThermsH * dtH;
    totals.hotWaterGasTherms += step.hotWaterGasThermsH * dtH;
    totals.heatingKbtu += step.heatingKbtuH * dtH;
    totals.coolingKbtu += step.coolingKbtuH * dtH;
    totals.heatRejectedKbtu += step.heatRejectedKbtuH * dtH;
    totals.plantKwh += step.plantKw * dtH;
    for (const id of Object.keys(step.structures)) totals.electricityKwhByStructure[id] += step.structures[id].electricKw * dtH;
    tempSum += step.outdoorF;
  }
  totals.meanOutdoorF = run.steps.length > 0 ? tempSum / run.steps.length : 0;
  return totals;
}

function line(modelRaw: number, scale: number, reported: number | null, tolerancePct: number): ValidationLine {
  const model = modelRaw * scale;
  const differencePct = reported && reported > 0 ? ((model - reported) / reported) * 100 : null;
  return {
    modelRaw,
    model,
    reported: reported ?? null,
    differencePct,
    withinTolerance: differencePct === null ? null : Math.abs(differencePct) <= tolerancePct,
  };
}

/**
 * Compares a modelled typical year with a reported year.
 *
 * The twin's floor plates are drawn from outlines and add up to more floor
 * area than the city's record covers, so the modelled totals are first scaled
 * by (reported floor area ÷ modelled floor area on the loop) — the comparison
 * is energy per square foot, expressed on the reported area. Without a
 * reported floor area nothing is scaled.
 */
export function compareWithReported(
  annual: AnnualTotals,
  plant: PlantParams,
  reported: ReportedYear | null,
  tolerancePct = VALIDATION_TOLERANCE_PCT,
): ValidationResult {
  const reportedArea = reported?.floorAreaSqFt && reported.floorAreaSqFt > 0 ? reported.floorAreaSqFt : null;
  const areaScale = reportedArea && plant.conditionedSqFt > 0 ? reportedArea / plant.conditionedSqFt : 1;
  const caveats = [
    'The model runs a typical year on a generated Seattle climate; the report is one actual year.',
    reportedArea
      ? `The twin models ${Math.round(plant.conditionedSqFt).toLocaleString('en-US')} sq ft on the loop; the city's record covers ${Math.round(reportedArea).toLocaleString('en-US')} sq ft. Modelled totals are scaled to the reported floor area before comparing.`
      : 'The report gives no floor area, so the modelled totals are compared unscaled.',
    'The report may not include every meter on the block (tenant, grocery and charger meters are unknown), so agreement shows the model is plausible, not that it is exact.',
  ];
  return {
    status: reported ? 'ok' : 'unavailable',
    reportedYear: reported?.year ?? null,
    tolerancePct,
    modelAreaSqFt: plant.conditionedSqFt,
    reportedAreaSqFt: reportedArea,
    areaScale,
    electricityKwh: line(annual.electricityKwh, areaScale, reported?.electricityKwh ?? null, tolerancePct),
    gasTherms: line(annual.gasTherms, areaScale, reported?.gasTherms ?? null, tolerancePct),
    caveats,
  };
}

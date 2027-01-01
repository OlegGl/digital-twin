/**
 * Behaviour model of the plant — public surface.
 *
 *   buildPlant(building, assumptionOverrides?)  → PlantParams
 *   buildInputs({ fromMs, toMs, weather? })     → ModelInputs   (every point carries its origin)
 *   simulate(plant, inputs, options?)           → ModelRun      (options: equipment out of service, what-if inputs)
 *   typicalYear(plant, options?)                → AnnualTotals
 *   compareWithReported(annual, plant, year)    → ValidationResult
 *   runModel({ building, weather, energy, nowMs, hours }) → ModelResponse (what /api/model returns)
 *
 * Nothing in here fetches: callers pass in whatever real data they have.
 */
import type { BuildingConfig } from '@/lib/buildingSchema';
import type { EnergyData, SourceInfo, SourceResult, WeatherData } from '@/lib/realworld/types';
import { assumptionRows, type AssumptionRow, type AssumptionValues } from './assumptions';
import { buildInputs, STEP_MINUTES, summariseOrigins, type OriginSummary } from './inputs';
import { buildPlant } from './plant';
import { simulate } from './simulate';
import type {
  InputOrigin, ModelStep, PlantParams, ReportedYear, SimulateOptions, StructureStep, UseKind, ValidationResult,
} from './types';
import { compareWithReported, typicalYear } from './validate';

export * from './types';
export { ASSUMPTIONS, BASIS_LABEL, assumptionRows, assumptionValues } from './assumptions';
export type { Assumption, AssumptionBasis, AssumptionKey } from './assumptions';
export { generatedOccupancy, generatedOutdoorF, generatedSolar, seattleTime } from './climate';
export { buildInputs, overrideInputs, summariseOrigins, STEP_MINUTES } from './inputs';
export type { BuildInputsArgs, OriginSummary } from './inputs';
export { buildPlant, floorUse } from './plant';
export { hasPlantModel } from './registry';
export { simulate } from './simulate';
export { compareWithReported, typicalYear, VALIDATION_TOLERANCE_PCT } from './validate';

const HOUR = 3_600_000;
/** Hours simulated before the window so the loop temperature has settled when the window starts. */
const WARMUP_HOURS = 12;
export const DEFAULT_MODEL_HOURS = 24;
export const MAX_MODEL_HOURS = 168;

export interface ModelInputRow {
  t: number;
  outdoorF: number;
  origin: InputOrigin;
  solar: number;
  occupancy: Record<UseKind, number>;
}

export interface ModelOutputRow extends Omit<ModelStep, 'structures'> {
  /** Origin of the outdoor temperature this step was computed from. */
  inputOrigin: InputOrigin;
  structures: Record<string, StructureStep>;
}

export interface ModelResponse {
  buildingId: string;
  generatedAt: string;
  /** "Now" on the model's grid: steps before it are the past, steps after it the forecast. */
  nowMs: number;
  stepMinutes: number;
  hours: number;
  weather: {
    /** Where the outdoor temperature of the window comes from. */
    status: OriginSummary['overall'];
    points: Pick<OriginSummary, 'real' | 'forecast' | 'generated'>;
    source: SourceInfo | null;
    /** Why the weather source gave nothing, when it did not. */
    error: string | null;
    /** One line for the reader. */
    detail: string;
  };
  /** One line describing every output: always modelled, and from what. */
  outputDetail: string;
  /** Sun and schedules of use are generated for every point. */
  scheduleOrigin: 'generated';
  structures: Array<{ id: string; name: string; areaSqFt: number; uses: UseKind[] }>;
  plant: { loopLowF: number; loopHighF: number; boilerCount: number; boilersAvailable: number };
  inputs: ModelInputRow[];
  outputs: ModelOutputRow[];
  assumptions: AssumptionRow[];
  validation: ValidationResult & { source: SourceInfo | null };
}

const round = (v: number, digits: number) => {
  const m = 10 ** digits;
  return Math.round(v * m) / m;
};

// A typical year is a pure function of the plant, so it is worked out once per set of values.
const yearCache = new Map<string, ReturnType<typeof typicalYear>>();
function cachedTypicalYear(plant: PlantParams) {
  const key = JSON.stringify([plant.structures, plant.values]);
  let hit = yearCache.get(key);
  if (!hit) {
    hit = typicalYear(plant);
    if (yearCache.size > 20) yearCache.clear();
    yearCache.set(key, hit);
  }
  return hit;
}

/** The latest reported year that has a figure to compare. */
export function latestReportedYear(energy: EnergyData | null | undefined): ReportedYear | null {
  const year = [...(energy?.years ?? [])].reverse().find((y) => y.electricityKwh !== null || y.gasTherms !== null);
  if (!year) return null;
  return { year: year.year, electricityKwh: year.electricityKwh, gasTherms: year.gasTherms, floorAreaSqFt: energy?.floorAreaSqFt ?? null };
}

export interface RunModelArgs {
  building: BuildingConfig;
  /** Result of the weather source, or null when it was not asked. */
  weather: SourceResult<WeatherData> | null;
  /** Result of the yearly energy source, or null when it was not asked. */
  energy: SourceResult<EnergyData> | null;
  nowMs: number;
  /** Hours shown before and after now. */
  hours?: number;
  assumptions?: Partial<AssumptionValues>;
  options?: SimulateOptions;
}

/** Inputs, a simulation around `nowMs`, the assumptions and the yearly check, ready to serve. */
export function runModel({ building, weather, energy, nowMs, hours = DEFAULT_MODEL_HOURS, assumptions, options }: RunModelArgs): ModelResponse {
  const plant = buildPlant(building, assumptions);
  const step = STEP_MINUTES * 60_000;
  const now = Math.floor(nowMs / step) * step;
  const from = now - hours * HOUR;
  const realWeather = weather?.status === 'ok' ? weather.data : null;
  const inputs = buildInputs({ fromMs: from - WARMUP_HOURS * HOUR, toMs: now + hours * HOUR, weather: realWeather });
  const run = simulate(plant, inputs, options);
  const first = inputs.points.findIndex((p) => p.t >= from);
  const shownInputs = inputs.points.slice(first);
  const shownSteps = run.steps.slice(first);
  const origins = summariseOrigins(shownInputs);

  const weatherDetail =
    origins.overall === 'real'
      ? 'Outdoor temperature is real: observed, then forecast.'
      : origins.overall === 'mixed'
        ? 'Outdoor temperature is real where it is published (observed, then forecast) and generated for the rest of the period.'
        : weather?.status === 'unavailable'
          ? 'The weather source is not answering: outdoor temperature is generated from a Seattle climate profile.'
          : 'Outdoor temperature is generated from a Seattle climate profile.';
  const outputDetail =
    origins.overall === 'generated'
      ? 'modelled from generated weather'
      : origins.overall === 'mixed'
        ? 'modelled from real outdoor temperature, and from generated weather where none is published'
        : 'modelled from real outdoor temperature';

  const validation = compareWithReported(cachedTypicalYear(plant), plant, latestReportedYear(energy?.status === 'ok' ? energy.data : null));

  return {
    buildingId: building.id,
    generatedAt: new Date(nowMs).toISOString(),
    nowMs: now,
    stepMinutes: STEP_MINUTES,
    hours,
    weather: {
      status: origins.overall,
      points: { real: origins.real, forecast: origins.forecast, generated: origins.generated },
      source: weather?.source ?? null,
      error: weather?.status === 'unavailable' ? weather.error : null,
      detail: weatherDetail,
    },
    outputDetail,
    scheduleOrigin: 'generated',
    structures: plant.structures.map((s) => ({ id: s.id, name: s.name, areaSqFt: s.areaSqFt, uses: s.uses.map((u) => u.kind) })),
    plant: {
      loopLowF: plant.values.loopLowF,
      loopHighF: plant.values.loopHighF,
      boilerCount: plant.values.boilerCount,
      boilersAvailable: run.boilersAvailable,
    },
    inputs: shownInputs.map((p) => ({
      t: p.t,
      outdoorF: round(p.outdoorF, 1),
      origin: p.origin,
      solar: round(p.solar, 3),
      occupancy: Object.fromEntries(Object.entries(p.occupancy).map(([k, v]) => [k, round(v, 3)])) as Record<UseKind, number>,
    })),
    outputs: shownSteps.map((s, i) => ({
      t: s.t,
      inputOrigin: shownInputs[i].origin,
      outdoorF: round(s.outdoorF, 1),
      loopSupplyF: round(s.loopSupplyF, 2),
      loopReturnF: round(s.loopReturnF, 2),
      heatingKbtuH: round(s.heatingKbtuH, 1),
      coolingKbtuH: round(s.coolingKbtuH, 1),
      unmetHeatingKbtuH: round(s.unmetHeatingKbtuH, 1),
      unmetCoolingKbtuH: round(s.unmetCoolingKbtuH, 1),
      heatFromLoopKbtuH: round(s.heatFromLoopKbtuH, 1),
      heatToLoopKbtuH: round(s.heatToLoopKbtuH, 1),
      boilersFiring: s.boilersFiring,
      boilerHeatKbtuH: round(s.boilerHeatKbtuH, 1),
      heatRejectedKbtuH: round(s.heatRejectedKbtuH, 1),
      boilerGasThermsH: round(s.boilerGasThermsH, 2),
      hotWaterGasThermsH: round(s.hotWaterGasThermsH, 2),
      gasThermsH: round(s.gasThermsH, 2),
      plantKw: round(s.plantKw, 1),
      electricKw: round(s.electricKw, 1),
      structures: Object.fromEntries(
        Object.entries(s.structures).map(([id, v]) => [
          id,
          { heatingKbtuH: round(v.heatingKbtuH, 1), coolingKbtuH: round(v.coolingKbtuH, 1), electricKw: round(v.electricKw, 1) },
        ]),
      ),
    })),
    assumptions: assumptionRows(plant.values),
    validation: { ...validation, source: energy?.source ?? null },
  };
}

/**
 * Behaviour model of the plant: shared types.
 *
 * Units: temperatures in °F, heat flows in kBtu/h, electricity in kW, gas in
 * therms/h (1 therm = 100 kBtu), time as epoch milliseconds.
 */
import type { AssumptionRow, AssumptionValues } from './assumptions';

/** How a part of the block is used; selects its schedule and intensities. */
export type UseKind = 'hotel' | 'residential' | 'grocery' | 'retail' | 'garage';
export const USE_KINDS: UseKind[] = ['hotel', 'residential', 'grocery', 'retail', 'garage'];

/**
 * Where an input value comes from:
 *  - real: observed (National Weather Service station);
 *  - forecast: a real published forecast;
 *  - generated: made by this code (climate profile, schedules).
 */
export type InputOrigin = 'real' | 'forecast' | 'generated';

export interface ModelInputPoint {
  t: number;
  outdoorF: number;
  /** Origin of the outdoor temperature at this point. */
  origin: InputOrigin;
  /** Sun strength 0…1. Always generated. */
  solar: number;
  /** Use of each kind of space, 0…1 of full use. Always generated. */
  occupancy: Record<UseKind, number>;
}

export interface ModelInputs {
  stepMinutes: number;
  points: ModelInputPoint[];
  /** Origin of the series that are generated for every point. */
  scheduleOrigin: 'generated';
}

// ─── plant parameters ────────────────────────────────────────────────────────

export interface StructureUse {
  kind: UseKind;
  areaSqFt: number;
  floors: number;
}

export interface StructureParams {
  id: string;
  name: string;
  uses: StructureUse[];
  areaSqFt: number;
  floors: number;
}

/** Everything the simulation needs to know about the block. */
export interface PlantParams {
  buildingId: string;
  structures: StructureParams[];
  /** Floor area on the heat-pump loop (everything but the garage). */
  conditionedSqFt: number;
  values: AssumptionValues;
  /** Heat stored per °F of loop temperature, kBtu/°F. */
  loopThermalMassKbtuPerF: number;
  /** Heat one boiler adds to the loop at full fire, kBtu/h. */
  boilerOutputKbtuH: number;
  /** Most heat the fluid coolers can reject, kBtu/h. */
  heatRejectionKbtuH: number;
}

// ─── simulation ──────────────────────────────────────────────────────────────

/** What a caller may change for one run without touching the plant or the inputs. */
export interface SimulateOptions {
  /** Loop temperature at the first step. Default: the setpoint the first step pulls towards. */
  initialLoopF?: number;
  /** Boilers able to fire (0…boilerCount). Default: all of them. */
  boilersAvailable?: number;
  /** Share of the heat-rejection capacity in service, 0…1. Default 1. */
  heatRejectionAvailable?: number;
  /** DC fast chargers in the garage. Default: the assumption. */
  evChargers?: number;
  /** Replace the outdoor temperature: one value for every step, or a function of the step. */
  outdoorF?: number | ((point: ModelInputPoint, index: number) => number);
  /** Shift the outdoor temperature by this many °F (applied after `outdoorF`). */
  outdoorOffsetF?: number;
  /** Multiply use of the space: one factor for all, or one per kind. */
  occupancyScale?: number | Partial<Record<UseKind, number>>;
  /**
   * Equipment in service at one step, where it differs from the run-wide values above
   * (an outage that starts and ends inside the run). Return nothing to keep the run-wide values.
   */
  equipmentAt?: (point: ModelInputPoint, index: number) => StepEquipment | null | undefined;
}

/** What `equipmentAt` may change for a single step. */
export interface StepEquipment {
  /** Boilers able to fire at this step (0…boilerCount). */
  boilersAvailable?: number;
  /** Share of the heat-rejection capacity in service at this step, 0…1. */
  heatRejectionAvailable?: number;
  /** DC fast chargers in the garage at this step. */
  evChargers?: number;
  /**
   * False: the gas supply is lost at this step — no boiler can fire and nothing
   * else burns gas (hot water, cooking). Default true.
   */
  gasAvailable?: boolean;
  /**
   * False: the electricity supply is lost at this step and nothing electric runs —
   * no lights or equipment in the spaces, no refrigeration, no chargers, no heat
   * pumps (all heating and cooling goes unmet), no loop pumps, no heat-rejection
   * fans and no boilers (their burners and pumps need power). The loop then keeps
   * its temperature: the model has no heat loss from the loop itself. Default true.
   */
  electricityAvailable?: boolean;
  /** Loop setpoints at this step (the boilers hold the low one, heat rejection the high one). Default: the assumptions. */
  loopLowF?: number;
  loopHighF?: number;
  /** Indoor temperatures held at this step when heating and when cooling. Default: the assumptions. */
  heatingSetpointF?: number;
  coolingSetpointF?: number;
}

export interface StructureStep {
  heatingKbtuH: number;
  coolingKbtuH: number;
  electricKw: number;
}

export interface ModelStep {
  t: number;
  outdoorF: number;
  /** Loop temperature leaving the plant at the start of the step. */
  loopSupplyF: number;
  /** Loop temperature coming back from the heat pumps. */
  loopReturnF: number;
  /** Heating and cooling the spaces ask for, summed over structures. */
  heatingKbtuH: number;
  coolingKbtuH: number;
  /** Load the heat pumps could not meet because the loop was out of range. */
  unmetHeatingKbtuH: number;
  unmetCoolingKbtuH: number;
  /** Heat the heating heat pumps take out of the loop. */
  heatFromLoopKbtuH: number;
  /** Heat the cooling heat pumps put into the loop. */
  heatToLoopKbtuH: number;
  boilersFiring: number;
  boilerHeatKbtuH: number;
  heatRejectedKbtuH: number;
  /** Gas burnt by the loop boilers, by hot water and cooking, and both together. */
  boilerGasThermsH: number;
  hotWaterGasThermsH: number;
  gasThermsH: number;
  /** Loop pumps and heat-rejection fans. */
  plantKw: number;
  /** Electric demand of everything: structures and plant. */
  electricKw: number;
  structures: Record<string, StructureStep>;
}

export interface ModelRun {
  stepMinutes: number;
  steps: ModelStep[];
  /** Loop temperature after the last step. */
  finalLoopF: number;
  loopThermalMassKbtuPerF: number;
  boilersAvailable: number;
}

// ─── validation against the reported year ────────────────────────────────────

export interface AnnualTotals {
  /** Hours simulated. */
  hours: number;
  electricityKwh: number;
  gasTherms: number;
  boilerGasTherms: number;
  hotWaterGasTherms: number;
  heatingKbtu: number;
  coolingKbtu: number;
  heatRejectedKbtu: number;
  electricityKwhByStructure: Record<string, number>;
  plantKwh: number;
  /** Mean outdoor temperature of the generated year. */
  meanOutdoorF: number;
}

export interface ReportedYear {
  year: number;
  electricityKwh: number | null;
  gasTherms: number | null;
  /** Floor area the report covers, when published. */
  floorAreaSqFt: number | null;
}

export interface ValidationLine {
  /** Modelled typical year for the whole twin, unscaled. */
  modelRaw: number;
  /** Modelled typical year scaled to the floor area the report covers. */
  model: number;
  reported: number | null;
  /** (model − reported) / reported × 100. Null when nothing was reported. */
  differencePct: number | null;
  withinTolerance: boolean | null;
}

export interface ValidationResult {
  /** 'ok' when a reported year was compared; 'unavailable' when the source gave none. */
  status: 'ok' | 'unavailable';
  reportedYear: number | null;
  tolerancePct: number;
  /** Floor area the twin models on the loop, and the area the city report covers. */
  modelAreaSqFt: number;
  reportedAreaSqFt: number | null;
  /** reportedArea / modelArea, applied to the modelled totals before comparing (1 when unknown). */
  areaScale: number;
  electricityKwh: ValidationLine;
  gasTherms: ValidationLine;
  /** What the comparison does and does not show, in plain words. */
  caveats: string[];
}

export type { AssumptionRow, AssumptionValues };

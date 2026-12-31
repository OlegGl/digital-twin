/**
 * What a what-if run returns. Units as in the behaviour model: °F, kBtu/h, kW,
 * therms, epoch milliseconds.
 */
import type { SourceInfo } from '@/lib/realworld/types';
import type { InputOrigin, UseKind } from '@/lib/model/types';
import type { AssumptionUsed } from './assumptions';
import type { ChangeChip, WhatIfChanges } from './changes';
import type { DependencyResult } from './dependencies';

/** One 15-minute step of a run, from now on. */
export interface WhatIfRow {
  t: number;
  outdoorF: number;
  loopSupplyF: number;
  loopReturnF: number;
  heatingKbtuH: number;
  coolingKbtuH: number;
  unmetHeatingKbtuH: number;
  unmetCoolingKbtuH: number;
  boilersFiring: number;
  /** Boilers able to fire at this step. */
  boilersAvailable: number;
  /** Boilers the loads of this step call for, whatever is in service. */
  boilersNeeded: number;
  heatRejectedKbtuH: number;
  /** Heat rejection in service at this step, and what the loads call for. */
  heatRejectionCapacityKbtuH: number;
  heatRejectionNeededKbtuH: number;
  gasThermsH: number;
  electricKw: number;
  /** Electric demand of each structure. */
  structureKw: Record<string, number>;
}

export interface WhatIfRun {
  rows: WhatIfRow[];
}

export interface ShortfallSummary {
  /** Largest shortfall, when it happens and what share of the load it is. */
  peakKbtuH: number;
  peakAt: number | null;
  peakSharePct: number;
  hours: number;
  totalKbtu: number;
  /** First and last step with a shortfall. */
  from: number | null;
  to: number | null;
}

export interface RunSummary {
  loopMinF: number;
  loopMinAt: number;
  loopMaxF: number;
  loopMaxAt: number;
  hoursBelowBand: number;
  hoursAboveBand: number;
  hoursOutsideBand: number;
  /** How far below the low setpoint and above the high one the loop gets (0 when it does not). */
  maxBelowBandF: number;
  maxAboveBandF: number;
  unmetHeating: ShortfallSummary;
  unmetCooling: ShortfallSummary;
  boilersFiringPeak: number;
  boilersNeededPeak: number;
  boilersAvailableMin: number;
  /** Fewest boilers left over at any step: in service minus needed (negative: short). */
  boilersSpareMin: number;
  heatRejectionNeededPeakKbtuH: number;
  heatRejectionCapacityMinKbtuH: number;
  /** Smallest margin of heat rejection at any step: in service minus needed (negative: short). */
  heatRejectionSpareMinKbtuH: number;
  peakKw: number;
  peakKwAt: number;
  peakKwByStructure: Record<string, number>;
  electricityKwh: number;
  gasTherms: number;
  /** Energy cost over the horizon at the assumed tariffs. */
  costUsd: number;
}

/** A structure that would feel a shortfall, with estimates of how its rooms would drift. */
export interface AffectedStructure {
  id: string;
  name: string;
  mode: 'heating' | 'cooling';
  /** The structure's share of the largest shortfall. */
  shortfallKbtuH: number;
  /** Estimate: how fast rooms would drift at first, °F per hour. */
  driftFPerHour: number;
  /** Estimate: how far indoor temperature would end up from its setpoint if the shortfall lasted. */
  settleF: number;
}

export interface WhatIfComparison {
  /** True when the scenario's results equal the baseline's at every step. */
  identical: boolean;
  horizonHours: number;
  baseline: RunSummary;
  scenario: RunSummary;
  delta: {
    peakKw: number;
    peakKwPct: number;
    peakKwByStructure: Record<string, number>;
    electricityKwh: number;
    electricityPct: number;
    gasTherms: number;
    gasPct: number;
    costUsd: number;
    loopMinF: number;
    loopMaxF: number;
    hoursOutsideBand: number;
  };
  /** Structures short of heating or cooling in the scenario, largest shortfall first. */
  affected: AffectedStructure[];
  /** Scenario peak as a share of the assumed service capacity, percent. */
  serviceLoadPct: number;
}

export type FindingSeverity = 'problem' | 'watch' | 'info';

export interface WhatIfFinding {
  id: string;
  severity: FindingSeverity;
  /** The consequence in a few words. */
  title: string;
  /** One or two plain sentences with the figures. */
  detail: string;
  /** Structures the finding names. */
  structureIds?: string[];
}

export interface WhatIfInputRow {
  t: number;
  outdoorF: number;
  origin: InputOrigin;
  solar: number;
  occupancy: Record<UseKind, number>;
}

export interface WhatIfResponse {
  buildingId: string;
  generatedAt: string;
  /** "Now" on the model's grid: where both runs start to differ. */
  nowMs: number;
  stepMinutes: number;
  hours: number;
  /** The changes as applied (no-ops removed), and one label for each. */
  changes: WhatIfChanges;
  changeList: ChangeChip[];
  /** The equipment outage window on the time axis, when the changes have one. */
  outage: { from: number; to: number } | null;
  /** Where the baseline's outdoor temperature comes from. */
  weather: {
    status: 'real' | 'mixed' | 'generated';
    points: { real: number; forecast: number; generated: number };
    source: SourceInfo | null;
    error: string | null;
    detail: string;
  };
  inputs: {
    /** Baseline inputs, each point with its origin (real, forecast or generated). */
    baseline: WhatIfInputRow[];
    /** Scenario inputs: a point whose temperature was changed is 'generated'. */
    scenario: WhatIfInputRow[];
    /** True when the scenario's outdoor temperature differs from the baseline's. */
    weatherChanged: boolean;
    /** One line on what the scenario's inputs are. */
    scenarioDetail: string;
    scheduleOrigin: 'generated';
  };
  /** One line that goes with every modelled figure. */
  outputDetail: string;
  plant: {
    loopLowF: number;
    loopHighF: number;
    loopTripLowF: number;
    loopTripHighF: number;
    boilerCount: number;
    boilerOutputKbtuH: number;
    heatRejectionKbtuH: number;
    evChargerCount: number;
    serviceCapacityKw: number;
  };
  structures: Array<{ id: string; name: string }>;
  baseline: WhatIfRun;
  scenario: WhatIfRun;
  comparison: WhatIfComparison;
  findings: WhatIfFinding[];
  /** The drawing's answer for the equipment taken out, when the changes name one. */
  dependencies: DependencyResult | null;
  assumptionsUsed: AssumptionUsed[];
}

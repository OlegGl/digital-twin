/**
 * A simulation result in the shape a what-if run has, so what already draws
 * and prices a what-if (`WhatIfCharts`, `WhatIfSummary`, `estimateWhatIfCost`,
 * `WhatIfCost`) can be given a simulation run as it is. Pure; safe in a client
 * component.
 *
 * Where a stored row is an hour or a day, each row of the adapted run carries:
 * the MEAN of temperatures, loads, electric demand and gas; the PEAK of unmet
 * heating and cooling and of boilers firing and needed (a shortfall inside the
 * row must not be averaged away); the LEAST boilers and heat rejection in
 * service. The comparison and the findings are passed through untouched — they
 * were worked out from every 15-minute step.
 *
 * Not carried: sun and use of the space (a run does not store them: 0 here),
 * and an outage window (a simulation can have any number: always null).
 */
import type { UseKind } from '@/lib/model/types';
import type { ChangeChip } from '@/lib/whatif/changes';
import type { WhatIfInputRow, WhatIfResponse, WhatIfRow } from '@/lib/whatif/types';
import { unpackSeries } from './aggregate';
import type { SeriesRow, SeriesSide, SimulationResult } from './types';

const NO_OCCUPANCY: Record<UseKind, number> = { hotel: 0, residential: 0, grocery: 0, retail: 0, garage: 0 };

function rowOf(t: number, s: SeriesSide): WhatIfRow {
  return {
    t,
    outdoorF: s.outdoorF.mean,
    loopSupplyF: s.loopSupplyF.mean,
    loopReturnF: s.loopReturnF,
    heatingKbtuH: s.heatingKbtuH.mean,
    coolingKbtuH: s.coolingKbtuH.mean,
    unmetHeatingKbtuH: s.unmetHeatingKbtuH.peak,
    unmetCoolingKbtuH: s.unmetCoolingKbtuH.peak,
    boilersFiring: s.boilersFiringPeak,
    boilersAvailable: s.boilersAvailableMin,
    boilersNeeded: s.boilersNeededPeak,
    heatRejectedKbtuH: s.heatRejectedKbtuH.mean,
    heatRejectionCapacityKbtuH: s.heatRejectionCapacityMinKbtuH,
    heatRejectionNeededKbtuH: s.heatRejectionNeededPeakKbtuH,
    gasThermsH: s.gasThermsH.mean,
    electricKw: s.electricKw.mean,
    structureKw: { ...s.structureKw },
  };
}

const inputOf = (row: SeriesRow, side: SeriesSide, scenario: boolean): WhatIfInputRow => ({
  t: row.t,
  outdoorF: side.outdoorF.mean,
  // A row of mixed origins is drawn as generated: it is not real throughout.
  origin: scenario && side.outdoorF.mean !== row.baseline.outdoorF.mean ? 'generated' : row.weatherOrigin === 'mixed' ? 'generated' : row.weatherOrigin,
  solar: 0,
  occupancy: NO_OCCUPANCY,
});

export function toWhatIfResponse(result: SimulationResult): WhatIfResponse {
  const series = unpackSeries(result.series);
  return {
    buildingId: result.buildingId,
    generatedAt: result.generatedAt,
    nowMs: result.window.from,
    stepMinutes: result.stepMinutes,
    hours: result.window.hours,
    changes: {},
    // One chip per item; the keys are the items' own ids, not a what-if's change keys.
    changeList: result.items.map((i) => ({ key: i.itemId, label: i.label })) as unknown as ChangeChip[],
    outage: null,
    weather: {
      status: result.weather.status, points: result.weather.points, source: result.weather.source, error: result.weather.error, detail: result.weather.detail,
    },
    inputs: {
      baseline: series.map((row) => inputOf(row, row.baseline, false)),
      scenario: series.map((row) => inputOf(row, row.scenario, true)),
      weatherChanged: result.weather.scenarioChanged,
      scenarioDetail: result.weather.scenarioDetail,
      scheduleOrigin: 'generated',
    },
    outputDetail: result.outputDetail,
    plant: result.plant,
    structures: result.structures,
    baseline: { rows: series.map((row) => rowOf(row.t, row.baseline)) },
    scenario: { rows: series.map((row) => rowOf(row.t, row.scenario)) },
    comparison: result.comparison,
    findings: result.findings.map(({ id, severity, title, detail, structureIds }) => ({ id, severity, title, detail, ...(structureIds ? { structureIds } : {}) })),
    dependencies: result.equipment[0]?.dependencies ?? null,
    assumptionsUsed: result.assumptionsUsed,
  };
}

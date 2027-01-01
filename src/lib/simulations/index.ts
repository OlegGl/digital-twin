/**
 * Saved simulations — the pure part, safe to import anywhere (client
 * components included). Server code: `./server.ts` (the service the routes
 * use), `./pgStore.ts`, `./http.ts`. Browser calls: `./client.ts`.
 *
 *   runSimulation({ building, weather, nowMs, simulation })  → SimulationResult
 *   simulationCatalog(building)                               → SimulationCatalog
 *   toWhatIfResponse(result)                                  → WhatIfResponse (for the existing charts and cost block)
 */
export * from './types';
export { controlDefs, controlLabel, WHOLE_NUMBER_CONTROLS } from './controls';
export { UTILITY_LABEL, itemChips, itemLabel, nameIndex } from './describe';
export type { NameIndex } from './describe';
export { STARTER_SIMULATIONS } from './starters';
export type { StarterSimulation } from './starters';
export {
  RESOLUTION_NOTE, WindowError, addSeattleMonths, clockFor, dateInWords, itemSpan, lengthInWords, resolutionFor, resolveWindow,
  seattleDateClock, seattleMidnight, whenLabel, windowLabel,
} from './window';
export type { ItemSpan, ResolvedWindow } from './window';
export { assertValidSimulation, simulationIssues } from './validate';
export { simulationCatalog } from './catalog';
export { runSimulation } from './run';
export type { RunSimulationArgs } from './run';
export { aggregateSeries, packSeries, unpackSeries } from './aggregate';
export { exportFileName, runToCsv } from './export';
export { toWhatIfResponse } from './chart';

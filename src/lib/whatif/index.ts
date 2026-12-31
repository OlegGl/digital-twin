/**
 * "What if" on the building — public surface.
 *
 *   runWhatIf({ building, weather, nowMs, hours?, changes })  → WhatIfResponse
 *       baseline and scenario runs of the behaviour model, their comparison and plain-language findings
 *   dependentsOf(building, nodeId, unitsOut?)                 → DependencyResult
 *       what depends on a piece of equipment, per the twin's drawing
 *
 * Pure: nothing in here fetches, writes, or knows about alerts.
 */
export * from './types';
export { WHATIF_ASSUMPTIONS, whatIfAssumptionRows, whatIfAssumptionValues } from './assumptions';
export type { AssumptionUsed } from './assumptions';
export {
  DEFAULT_WHATIF_HOURS, MAX_WHATIF_HOURS, DESIGN_WEATHER, DESIGN_WEATHER_INFO, OCCUPANCY_GROUPS, WHATIF_PRESETS, WhatIfChangesSchema,
  describeChanges, hasChanges, normaliseChanges, queryToRun, removeChange, runToQuery, tonightWindow,
} from './changes';
export type { ChangeChip, ChangeKey, DesignWeather, OccupancyGroup, WhatIfChanges, WhatIfPreset, WhatIfQuery } from './changes';
export {
  DRAWING_BASIS, UnknownNodeError, buildDependencyGraph, dependentsOf, equipmentChanges, listEquipment, modelEquipment,
} from './dependencies';
export type { DependencyGraph, DependencyResult, DependentNode, EquipmentOption, EquipmentUnits, ModelEffect, ModelEquipmentKind } from './dependencies';
export { findingsOf, seattleClock } from './findings';
export { WHATIF_WARMUP_HOURS, WhatIfInputError, designOutdoorF, runWhatIf, scenarioInputs, summarise } from './run';
export type { RunWhatIfArgs } from './run';

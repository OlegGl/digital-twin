/**
 * Costing — public surface. PURE: safe in client components, server code,
 * scripts and tests. Server wiring (Postgres, the API orchestration) is in
 * `@/lib/costing/server`; the React hooks in `@/lib/costing/client`.
 *
 *   buildCostBook({ tenantId, buildingId?, tariffs?, assumptions? }) → CostBook   defaults overlaid with stored rows
 *   defaultCostBook(tenantId?, buildingId?)                          → CostBook   the built-in demo defaults alone
 *   estimateFaultCost(alert, { book, building, now, readings? })     → CostEstimate   (a) so far + per hour + per day
 *   estimatePredictionCost(prediction, { book, building, now })      → CostEstimate   (b) if ignored vs act now
 *   estimateWhatIfCost(whatIfResponse, { book, building })           → CostEstimate   (c) scenario vs baseline
 *   estimateIncidentCost(incidentLike, { book, building, alerts, now, realSensorIds? }) → CostEstimate
 *   summariseCosts({ buildingId, building, alerts, book, now, days, validation? })      → CostSummary   (d)
 *   energyBaseline({ validation, days, book })                       → EnergyBaseline   expected vs actual energy
 *
 * Every `CostEstimate` carries `money` (a platform `Money` whose `basis` is the
 * ids of the tariffs and assumptions used), the line items (quantity × rate,
 * each input with its origin), and `mark`: `generated` as soon as one input is
 * a demo estimate.
 */
export * from './types';
export { DEFAULT_RATES, DEFAULT_RATE_KEYS, POSSIBLE_UPSIDE, defaultRate } from './defaults';
export type { DefaultRate } from './defaults';
export {
  CURRENCY, ZERO, addRanges, basisOf, buildCostBook, countOrigins, defaultAssumption, defaultAssumptions, defaultCostBook, defaultTariff,
  defaultTariffs, exact, line, lineTerms, listRates, markOf, multiplyRanges, quantity, range, rate, rateId, rateTerm, ratesUsed, roundUp,
  subtractRanges, tariffKey, toMoney, totalOf,
} from './book';
export type { BuildCostBookArgs, LineArgs } from './book';
export { SPACE_USE_LABEL, dominantUse, locateSensor, spaceUse, structureAreas } from './site';
export type { SensorSite, SpaceUse } from './site';
export { FIRE_WATCH_AFTER_HOURS, estimateFaultCost, faultExcess, faultHours, faultLines } from './faults';
export type { FaultContext, FaultExcess, FaultLike, FaultLineOptions } from './faults';
export { equipmentKey, estimatePredictionCost, likelyFault } from './predictions';
export type { PredictionContext, PredictionLike } from './predictions';
export { estimateWhatIfCost } from './whatif';
export type { WhatIfCostContext, WhatIfLike } from './whatif';
export { energyBaseline } from './baseline';
export type { EnergyBaseline, EnergyBaselineArgs, EnergySide } from './baseline';
export { estimateIncidentCost } from './incident';
export type { IncidentCostContext, IncidentLike } from './incident';
export { summariseCosts } from './summary';
export type { CostSummary, EmissionsSummary, FaultCostItem, SummaryArgs } from './summary';
export { MemoryCostStore } from './store';
export type { CostStore } from './store';
export { CostingError, DEGRADED_COSTS, RateEditSchema, createCostingService } from './service';
export type { CostingService, RateEdit, RateList } from './service';

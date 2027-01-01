/**
 * Costing wired to Postgres and to the monitoring service — what the API
 * routes call. SERVER ONLY. The estimating itself is in the pure modules
 * beside this one.
 */
import type { NextRequest } from 'next/server';
import { z } from 'zod';
import type { BuildingConfig } from '@/lib/buildingSchema';
import { filterSimulation, type RequestSimulation } from '@/lib/auth/simulation';
import { runWithSession } from '@/lib/auth/tenantContext';
import { getBundledBuilding } from '@/lib/bundledBuildings';
import { runModel } from '@/lib/model';
import { parseSimulation, parseSimulationHistory } from '@/lib/monitoring/scenarios';
import { monitoring } from '@/lib/monitoring/service';
import { SIM_COOKIE, SIM_HISTORY_COOKIE, type Alert } from '@/lib/monitoring/types';
import { recordAudit, type Session } from '@/lib/platform/server';
import { predictBuilding } from '@/lib/predict';
import { hasPlantModel } from '@/lib/model/registry';
import { getRealWorldSite } from '@/lib/realworld/site';
import { fetchEnergy, fetchWeather } from '@/lib/realworld/sources';
import { DEFAULT_WHATIF_HOURS, MAX_WHATIF_HOURS, UnknownNodeError, WhatIfChangesSchema, WhatIfInputError, runWhatIf } from '@/lib/whatif';
import { estimateFaultCost } from './faults';
import { estimateIncidentCost } from './incident';
import { pgCostStore } from './pgStore';
import { estimatePredictionCost } from './predictions';
import { CostingError, createCostingService } from './service';
import { summariseCosts, type CostSummary } from './summary';
import type { CostEstimate, Rate } from './types';
import { estimateWhatIfCost } from './whatif';

export const costing = createCostingService({ store: pgCostStore });

export const MAX_SUMMARY_DAYS = 365;
export const DEFAULT_SUMMARY_DAYS = 30;

/** POST /api/costs/estimate */
export const EstimateRequestSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('alert'), buildingId: z.string().min(1), alertId: z.string().min(1) }).strict(),
  z.object({ kind: z.literal('prediction'), buildingId: z.string().min(1), sensorId: z.string().min(1) }).strict(),
  z.object({
    kind: z.literal('whatif'), buildingId: z.string().min(1), changes: WhatIfChangesSchema.optional(),
    hours: z.number().int().min(1).max(MAX_WHATIF_HOURS).optional(),
  }).strict(),
  z.object({
    kind: z.literal('incident'), buildingId: z.string().min(1), alertIds: z.array(z.string().min(1)).max(200),
    incidentId: z.string().min(1).optional(),
  }).strict(),
]);
export type EstimateRequest = z.infer<typeof EstimateRequestSchema>;

export interface EstimateResponse {
  buildingId: string;
  generatedAt: string;
  estimate: CostEstimate;
  /** Set when the stored cost book could not be read and the built-in defaults were used. */
  degraded?: string;
}

interface BuildingAlerts {
  building: BuildingConfig;
  alerts: Alert[];
  realSensorIds: string[];
}

/**
 * The simulator state to apply for `session`: the `dt_sim` cookies, limited to
 * the runs this role may see (a role without `simulator.run` is shown only the
 * runs someone with it registered — `src/lib/auth/simulation.ts`).
 */
function simulationOf(session: Session, request: NextRequest): Promise<RequestSimulation> {
  return filterSimulation(session, {
    simulation: parseSimulation(request.cookies.get(SIM_COOKIE)?.value),
    history: parseSimulationHistory(request.cookies.get(SIM_HISTORY_COOKIE)?.value),
  });
}

/**
 * The building and its alerts exactly as the requester sees them (their simulated faults included).
 * Must run inside `runWithSession`: `monitoring` and the building lookup read the current tenant.
 */
async function buildingAlerts(session: Session, buildingId: string, request: NextRequest, now: number): Promise<BuildingAlerts | null> {
  const { simulation, history } = await simulationOf(session, request);
  const [result, view] = await Promise.all([
    monitoring.getAlerts(buildingId, simulation, now, history),
    monitoring.peek(buildingId, simulation, now),
  ]);
  if (!result || !view) return null;
  return { building: view.building, alerts: result.response.alerts, realSensorIds: result.response.realSensorIds ?? [] };
}

const notFound = (what: string) => new CostingError(`${what} not found`, 404, 'not-found');

/**
 * One estimate for the signed-in tenant. Throws `CostingError` (400 / 404).
 * Everything runs with `session`'s tenant as the current scope, so a building
 * or an alert of another organisation is "not found".
 */
export function estimateFor(session: Session, body: EstimateRequest, request: NextRequest, now = Date.now()): Promise<EstimateResponse> {
  return runWithSession(session, () => estimateInScope(session, body, request, now));
}

async function estimateInScope(session: Session, body: EstimateRequest, request: NextRequest, now: number): Promise<EstimateResponse> {
  const book = await costing.book(session.tenantId, body.buildingId);
  const done = (estimate: CostEstimate): EstimateResponse => ({
    buildingId: body.buildingId, generatedAt: new Date(now).toISOString(), estimate, ...(book.degraded ? { degraded: book.degraded } : {}),
  });

  if (body.kind === 'whatif') {
    const site = hasPlantModel(body.buildingId) ? getRealWorldSite(body.buildingId) : null;
    const building = getBundledBuilding(body.buildingId);
    if (!site || !building) throw new CostingError('No behaviour model is configured for this building', 404, 'not-found');
    const weather = await fetchWeather(site);
    try {
      const result = runWhatIf({ building, weather, nowMs: now, hours: body.hours ?? DEFAULT_WHATIF_HOURS, changes: body.changes });
      return done(estimateWhatIfCost(result, { book, building }));
    } catch (err) {
      if (err instanceof WhatIfInputError || err instanceof UnknownNodeError) throw new CostingError(err.message, 400);
      throw err;
    }
  }

  if (body.kind === 'prediction') {
    const { simulation } = await simulationOf(session, request);
    const view = await monitoring.peek(body.buildingId, simulation, now);
    if (!view) throw notFound('Building');
    const { predictions } = predictBuilding(view.building, view.series, { now, exclude: view.alertSensorIds });
    const prediction = predictions.find((p) => p.sensorId === body.sensorId);
    if (!prediction) throw notFound('Early warning');
    return done(estimatePredictionCost(prediction, { book, building: view.building, now }));
  }

  const loaded = await buildingAlerts(session, body.buildingId, request, now);
  if (!loaded) throw notFound('Building');
  if (body.kind === 'alert') {
    const alert = loaded.alerts.find((a) => a.id === body.alertId);
    if (!alert) throw notFound('Alert');
    return done(estimateFaultCost(alert, {
      book, building: loaded.building, now, readings: loaded.realSensorIds.includes(alert.sensorId) ? 'real' : 'test',
    }));
  }
  return done(estimateIncidentCost(
    { alertIds: body.alertIds, buildingId: body.buildingId, ...(body.incidentId ? { id: body.incidentId } : {}) },
    { book, building: loaded.building, alerts: loaded.alerts, now, realSensorIds: loaded.realSensorIds },
  ));
}

/** GET /api/costs/summary — in `session`'s tenant scope, like `estimateFor`. */
export function summaryFor(session: Session, buildingId: string, days: number, request: NextRequest, now = Date.now()): Promise<CostSummary> {
  return runWithSession(session, () => summaryInScope(session, buildingId, days, request, now));
}

async function summaryInScope(session: Session, buildingId: string, days: number, request: NextRequest, now: number): Promise<CostSummary> {
  const [book, loaded] = await Promise.all([costing.book(session.tenantId, buildingId), buildingAlerts(session, buildingId, request, now)]);
  if (!loaded) throw notFound('Building');

  // The energy comparison needs a behaviour model and the reported year; without either it is left out.
  let validation: Parameters<typeof summariseCosts>[0]['validation'] = null;
  const site = getRealWorldSite(buildingId);
  const modelled = getBundledBuilding(buildingId);
  if (site && modelled && hasPlantModel(buildingId)) {
    try {
      const energy = await fetchEnergy(site);
      validation = runModel({ building: modelled, weather: null, energy, nowMs: now, hours: 1 }).validation;
    } catch (err) {
      console.warn('[costing] energy comparison unavailable', err);
    }
  }
  return summariseCosts({
    buildingId, building: loaded.building, alerts: loaded.alerts, book, now, days, realSensorIds: loaded.realSensorIds, validation,
  });
}

/** Stores an edit and records it in the audit trail. */
export async function editRate(session: Session, source: Rate['source'], input: unknown): Promise<Rate> {
  const before = typeof (input as { key?: unknown })?.key === 'string' ? (await costing.book(session.tenantId)).rates[(input as { key: string }).key] : undefined;
  const saved = await costing.edit(session.tenantId, source, input);
  await recordAudit({
    session,
    action: source === 'tariff' ? 'tariff.update' : 'cost_assumption.update',
    target: { type: source === 'tariff' ? 'tariff' : 'cost_assumption', id: saved.id },
    detail: {
      key: saved.key, low: saved.low, value: saved.value, high: saved.high, unit: saved.unit, origin: saved.origin,
      ...(before ? { before: { low: before.low, value: before.value, high: before.high, origin: before.origin } } : {}),
    },
  });
  return saved;
}

/** Puts a demo default back and records it in the audit trail. */
export async function resetRate(session: Session, source: Rate['source'], key: unknown): Promise<Rate> {
  const saved = await costing.reset(session.tenantId, source, key);
  await recordAudit({
    session,
    action: source === 'tariff' ? 'tariff.reset' : 'cost_assumption.reset',
    target: { type: source === 'tariff' ? 'tariff' : 'cost_assumption', id: saved.id },
    detail: { key: saved.key, low: saved.low, value: saved.value, high: saved.high, origin: saved.origin },
  });
  return saved;
}

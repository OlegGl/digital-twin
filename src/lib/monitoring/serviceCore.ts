/**
 * The monitoring service: evaluate a building, reconcile the result with the
 * alert registry, list alerts, record operator actions.
 *
 * Everything it needs from the outside world (store, building lookup, series
 * provider) is injected, so it runs unchanged against Postgres (`service.ts`)
 * and against an in-memory store in tests.
 */
import type { BuildingConfig } from '@/lib/buildingSchema';
import { assembleAlerts, deriveWorkflow, withActions, type StoredAction } from './assemble';
import { detect as runDetection, type DetectionResult, type KnownEpisode } from './engine';
import { simulationHolds } from './holds';
import { readableScopes, sensorScope, simulationFor } from './scope';
import { gridFloor, type BuildingSeries } from './series';
import { MAX_ACTIONS_PER_ALERT, SIMULATED_RETENTION_MS, type AlertRecord, type MonitoringStore, type StoreState } from './store';
import type { Alert, AlertActionRequest, AlertsResponse, SimulationState } from './types';

export interface ServiceDeps {
  store: MonitoringStore;
  getBuilding: (id: string) => Promise<BuildingConfig | null>;
  loadSeries: (building: BuildingConfig, now: number, simulation: SimulationState) => Promise<BuildingSeries>;
  /** How long a building's series is reused for the same simulation state and 5-minute bucket (ms). Default 15 s. */
  cacheTtlMs?: number;
  log?: (message: string, error: unknown) => void;
}

export const DEGRADED_MESSAGE = 'Alert history is unavailable — showing live detection only; acknowledgements and notes are not shown.';

/** Recorded episodes older than this (after clearing) no longer influence detection. */
const KNOWN_HORIZON_MS = 73 * 3_600_000;
const PURGE_INTERVAL_MS = 10 * 60_000;

export type ActionResult =
  | { status: 'ok'; alert: Alert }
  | { status: 'building-not-found' }
  | { status: 'alert-not-found' }
  /** The alert is not backed by real readings or by one of the requester's scenario runs. */
  | { status: 'not-recordable' }
  | { status: 'too-many-actions' }
  | { status: 'unavailable' };

interface SeriesEntry {
  at: number;
  value: Promise<{ building: BuildingConfig; series: BuildingSeries } | null>;
  /** Last detection on this series, reused while the recorded episodes are unchanged. */
  memo?: { fingerprint: string; result: DetectionResult };
}

interface Evaluation {
  building: BuildingConfig;
  /** Every alert to list: detected now, or open / recently resolved in the registry. */
  response: AlertsResponse;
  /** Alert id → the scope its record and actions live in (absent: not recordable). */
  scopeOf: Map<string, string>;
  /** Actions per alert id (already restricted to the alert's scope). */
  actionsOf: Map<string, StoredAction[]>;
  degraded: boolean;
  evaluationMs: number;
}

const stripped = (alert: Alert): Alert => ({ ...alert, actions: [], workflow: 'new' });

export function createMonitoringService(deps: ServiceDeps) {
  const ttl = deps.cacheTtlMs ?? 15_000;
  const log = deps.log ?? ((message, error) => console.error(message, error));
  const cache = new Map<string, SeriesEntry>();
  let lastPurge = 0;

  function seriesFor(buildingId: string, simulation: SimulationState, now: number): SeriesEntry {
    // The key carries the whole simulation state (run ids, start and end times),
    // so starting or stopping a scenario is seen at once.
    const key = `${buildingId}|${JSON.stringify(simulation)}|${gridFloor(now)}`;
    const wall = Date.now();
    const hit = cache.get(key);
    if (hit && ttl > 0 && wall - hit.at < ttl) return hit;
    const entry: SeriesEntry = {
      at: wall,
      value: (async () => {
        const building = await deps.getBuilding(buildingId);
        if (!building) return null;
        return { building, series: await deps.loadSeries(building, now, simulation) };
      })(),
    };
    entry.value.catch(() => cache.delete(key));
    if (ttl > 0) {
      cache.set(key, entry);
      if (cache.size > 64) {
        for (const [k, e] of cache) {
          if (wall - e.at >= ttl || cache.size > 64) cache.delete(k);
          if (cache.size <= 32) break;
        }
      }
    }
    return entry;
  }

  function invalidate(buildingId: string) {
    for (const key of cache.keys()) {
      if (key.startsWith(`${buildingId}|`)) cache.delete(key);
    }
  }

  function purgeSometimes(now: number) {
    const wall = Date.now();
    if (wall - lastPurge < PURGE_INTERVAL_MS) return;
    lastPurge = wall;
    deps.store.purgeSimulated(new Date(now - SIMULATED_RETENTION_MS)).catch((err) => log('monitoring: purge failed', err));
  }

  async function evaluate(buildingId: string, fullSimulation: SimulationState, now: number): Promise<Evaluation | null> {
    const simulation = simulationFor(buildingId, fullSimulation);
    const scopes = readableScopes(buildingId, simulation);
    const entry = seriesFor(buildingId, simulation, now);

    // One read of the registry per request, alongside the (cached) series.
    let degraded = false;
    const [loaded, state] = await Promise.all([
      entry.value,
      deps.store.load(buildingId, scopes).catch((err): StoreState => {
        log('monitoring: registry unavailable, serving live detection only', err);
        degraded = true;
        return { records: [], actions: [] };
      }),
    ]);
    if (!loaded) return null;
    const { building, series } = loaded;
    const started = performance.now();

    const scopeFor = (sensorId: string) => sensorScope(buildingId, sensorId, simulation, series.realSensorIds);
    const recordKey = (scope: string, id: string) => `${scope}|${id}`;
    const records = new Map(state.records.map((r) => [recordKey(r.scope, r.id), r]));

    // Recorded episodes that still shape detection: open ones and those that cleared in the last three days.
    const known: KnownEpisode[] = [];
    for (const r of state.records) {
      if (scopeFor(r.sensorId) !== r.scope) continue;
      const clearedAt = r.clearedAt ? new Date(r.clearedAt).getTime() : undefined;
      if (r.condition === 'cleared' && clearedAt !== undefined && clearedAt < now - KNOWN_HORIZON_MS) continue;
      known.push({
        id: r.id,
        sensorId: r.sensorId,
        faultType: r.faultType,
        startedAt: new Date(r.startedAt).getTime(),
        detectedAt: new Date(r.detectedAt).getTime(),
        ...(r.condition === 'cleared' ? { clearedAt: clearedAt ?? new Date(r.updatedAt).getTime() } : {}),
        severity: r.severity,
        ...(r.baseline ? { baseline: r.baseline } : {}),
      });
    }
    const fingerprint = known.map((k) => `${k.id}|${k.severity}|${k.clearedAt ?? ''}`).sort().join('\n');
    let detection: DetectionResult;
    let evaluationMs = 0;
    if (entry.memo && entry.memo.fingerprint === fingerprint) {
      detection = entry.memo.result;
    } else {
      detection = runDetection(building, series, known, simulationHolds(building, simulation, series.realSensorIds));
      entry.memo = { fingerprint, result: detection };
      evaluationMs = performance.now() - started;
    }

    // Reconcile with the registry. Writes happen only when something changed.
    const nowIso = new Date(now).toISOString();
    const upserts: AlertRecord[] = [];
    const scopeOf = new Map<string, string>();
    const detectedKeys = new Set<string>();
    const detected: Alert[] = [];
    for (const found of detection.alerts) {
      const scope = scopeFor(found.sensorId);
      if (scope === null) {
        detected.push(found); // listed live, never recorded
        continue;
      }
      const key = recordKey(scope, found.id);
      detectedKeys.add(key);
      scopeOf.set(found.id, scope);
      const record = records.get(key);
      let alert = found;
      // Once recorded as cleared, the time it cleared does not move.
      if (record?.condition === 'cleared' && record.clearedAt && found.condition === 'cleared') {
        alert = { ...found, clearedAt: record.clearedAt };
      }
      detected.push(alert);
      if (degraded) continue;
      if (!record) {
        const baseline = detection.baselines.get(found.id);
        upserts.push({
          id: found.id, buildingId, scope, sensorId: found.sensorId, faultType: found.faultType,
          severity: found.severity, condition: found.condition, workflow: 'new',
          startedAt: found.startedAt, detectedAt: found.detectedAt,
          ...(found.clearedAt ? { clearedAt: found.clearedAt } : {}),
          snapshot: stripped(found), ...(baseline ? { baseline } : {}),
          firstSeen: nowIso, updatedAt: nowIso,
        });
      } else if (record.severity !== alert.severity || record.condition !== alert.condition || (record.clearedAt ?? '') !== (alert.clearedAt ?? '')) {
        const { clearedAt: _was, ...rest } = record;
        void _was;
        upserts.push({
          ...rest, severity: alert.severity, condition: alert.condition,
          ...(alert.clearedAt ? { clearedAt: alert.clearedAt } : {}),
          snapshot: stripped(alert), updatedAt: nowIso,
        });
      }
    }

    // Recorded alerts that detection no longer reports: their fault is not in
    // the telemetry any more. They stay listed (open until resolved).
    const registryOnly: Alert[] = [];
    for (const record of state.records) {
      const key = recordKey(record.scope, record.id);
      if (detectedKeys.has(key) || scopeOf.has(record.id)) continue;
      scopeOf.set(record.id, record.scope);
      let snapshot = record.snapshot;
      if (record.condition === 'active') {
        snapshot = { ...snapshot, condition: 'cleared', clearedAt: nowIso };
        if (!degraded && scopeFor(record.sensorId) === record.scope) {
          upserts.push({ ...record, condition: 'cleared', clearedAt: nowIso, snapshot: stripped(snapshot), updatedAt: nowIso });
        }
      }
      registryOnly.push(snapshot);
    }

    if (upserts.length > 0) {
      try {
        await deps.store.saveRecords(upserts);
        purgeSometimes(now);
      } catch (err) {
        log('monitoring: could not record alerts', err);
        degraded = true;
      }
    }

    // Actions of each listed alert, from its own scope only.
    const actionsOf = new Map<string, StoredAction[]>();
    const visible: StoredAction[] = [];
    for (const action of state.actions) {
      if (scopeOf.get(action.alertId) !== action.scope) continue;
      visible.push(action);
      const list = actionsOf.get(action.alertId);
      if (list) list.push(action);
      else actionsOf.set(action.alertId, [action]);
    }

    const response = assembleAlerts(building, detected, visible, registryOnly, now);
    if (degraded) response.degraded = DEGRADED_MESSAGE;
    return { building, response, scopeOf, actionsOf, degraded, evaluationMs };
  }

  return {
    /** GET /api/alerts */
    async getAlerts(
      buildingId: string,
      simulation: SimulationState,
      now: number,
    ): Promise<{ response: AlertsResponse; evaluationMs: number } | null> {
      const result = await evaluate(buildingId, simulation, now);
      return result ? { response: result.response, evaluationMs: result.evaluationMs } : null;
    },

    /** POST /api/alerts/actions */
    async applyAction(request: AlertActionRequest, simulation: SimulationState, now: number): Promise<ActionResult> {
      const result = await evaluate(request.buildingId, simulation, now);
      if (!result) return { status: 'building-not-found' };
      const alert = result.response.alerts.find((a) => a.id === request.alertId);
      if (!alert) return { status: 'alert-not-found' };
      if (result.degraded) return { status: 'unavailable' };
      const scope = result.scopeOf.get(alert.id);
      if (scope === undefined) return { status: 'not-recordable' };

      const history = result.actionsOf.get(alert.id) ?? [];
      // Actions that would not change anything are accepted without a new record.
      const workflow = deriveWorkflow(history);
      const noop =
        (request.action === 'acknowledge' && workflow !== 'new') ||
        (request.action === 'resolve' && workflow === 'resolved') ||
        (request.action === 'reopen' && workflow !== 'resolved');
      if (noop) return { status: 'ok', alert };
      if (history.length >= MAX_ACTIONS_PER_ALERT) return { status: 'too-many-actions' };

      try {
        const next = deriveWorkflow([...history, { action: request.action }]);
        const stored = await deps.store.addAction({
          buildingId: request.buildingId,
          scope,
          alertId: alert.id,
          action: request.action,
          actor: request.actor,
          ...(request.note ? { note: request.note } : {}),
          workflow: next,
        });
        invalidate(request.buildingId);
        purgeSometimes(now);
        return { status: 'ok', alert: withActions(alert, [...history, stored]) };
      } catch (err) {
        log('monitoring: could not record action', err);
        return { status: 'unavailable' };
      }
    },
  };
}

export type MonitoringService = ReturnType<typeof createMonitoringService>;

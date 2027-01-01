/**
 * The monitoring service: evaluate a building, reconcile the result with the
 * alert registry, list alerts, record operator actions.
 *
 * Everything it needs from the outside world (store, building lookup, series
 * provider) is injected, so it runs unchanged against Postgres (`service.ts`)
 * and against an in-memory store in tests.
 */
import type { BuildingConfig } from '@/lib/buildingSchema';
import { sensorFreshnessOf } from '@/lib/integrations/sensorFreshness';
import { assembleAlerts, deriveWorkflow, withActions, type StoredAction } from './assemble';
import { detect as runDetection, type DetectionResult, type KnownEpisode } from './engine';
import { simulationHolds } from './holds';
import { readableScopes, sensorScope, simulationFor } from './scope';
import { gridFloor, latestValues, type BuildingSeries } from './series';
import { MAX_ACTIONS_PER_ALERT, SIMULATED_RETENTION_MS, type AlertRecord, type MonitoringStore, type NewAction, type StoreState } from './store';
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
  /** The same, for the read-only view (`peek`): kept apart so it never changes what `evaluate` reports. */
  peekMemo?: { fingerprint: string; result: DetectionResult };
  latest?: Record<string, number | null>;
}

interface Evaluation {
  building: BuildingConfig;
  /** Every alert to list: detected now, or open / recently resolved in the registry. */
  response: AlertsResponse;
  /** Listed alert id → the scope its record and actions live in (absent: not recordable). */
  scopeOf: Map<string, string>;
  /** Listed alert id → the id it is stored under (they differ for history alerts, see `historyId`). */
  storedIdOf: Map<string, string>;
  /** Actions per alert id (already restricted to the alert's scope). */
  actionsOf: Map<string, StoredAction[]>;
  /** Scopes of earlier simulation runs (history): only their resolved alerts are listed. */
  historyScopes: Set<string>;
  degraded: boolean;
  evaluationMs: number;
}

/** An alert resolved while its fault is still present is re-raised after this long. */
export const RERAISE_AFTER_MS = 15 * 60_000;
export const RERAISE_ACTOR = 'system';
export const RERAISE_NOTE = 'Re-raised — fault still present';

const stripped = (alert: Alert): Alert => ({ ...alert, actions: [], workflow: 'new' });

/**
 * Alert ids are tied to the 5-minute grid, so two runs of the same scenario
 * started in the same slot share one. The alert of the current run keeps the
 * plain id; an alert listed from another scope (simulation history) is exposed
 * as `<id>~<scope>` so both can be in one response and each can be addressed.
 */
export const historyId = (id: string, scope: string) => `${id}~${scope || 'shared'}`;

export function createMonitoringService(deps: ServiceDeps) {
  const ttl = deps.cacheTtlMs ?? 15_000;
  const log = deps.log ?? ((message, error) => console.error(message, error));
  const cache = new Map<string, SeriesEntry>();
  let lastPurge = 0;
  /** Re-raises being written right now (so overlapping requests do not write two). */
  const reraising = new Set<string>();
  /** Extremes of episodes in progress, as last evaluated by this instance (written with the next state change). */
  const running = new Map<string, { peak: number; trough: number }>();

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

  async function evaluate(
    buildingId: string,
    fullSimulation: SimulationState,
    now: number,
    history: string[] = [],
  ): Promise<Evaluation | null> {
    const simulation = simulationFor(buildingId, fullSimulation);
    const currentScopes = readableScopes(buildingId, simulation);
    // Earlier runs of this browser: readable, but only for what was resolved in them.
    const historyScopes = new Set(history.filter((id) => id && !currentScopes.includes(id)));
    const scopes = [...currentScopes, ...historyScopes];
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

    const runKey = (scope: string, id: string) => `${buildingId}|${scope}|${id}`;
    const extremesOf = (r: AlertRecord): { peak?: number; trough?: number } => {
      const seen = running.get(runKey(r.scope, r.id));
      const peak = Math.max(r.peak ?? -Infinity, seen?.peak ?? -Infinity);
      const trough = Math.min(r.trough ?? Infinity, seen?.trough ?? Infinity);
      return { ...(Number.isFinite(peak) ? { peak } : {}), ...(Number.isFinite(trough) ? { trough } : {}) };
    };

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
        ...extremesOf(r),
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
    const storedIdOf = new Map<string, string>();
    /** scope|stored id → the id the alert is listed under. */
    const listedAs = new Map<string, string>();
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
      storedIdOf.set(found.id, found.id);
      const extremes = detection.extremes.get(found.id);
      if (extremes) {
        if (found.condition === 'active') {
          if (running.size > 2000) running.clear();
          running.set(runKey(scope, found.id), extremes);
        } else {
          running.delete(runKey(scope, found.id));
        }
      }
      const record = records.get(key);
      let alert = found;
      // Once recorded as cleared, the time it cleared does not move.
      if (record?.condition === 'cleared' && record.clearedAt && found.condition === 'cleared') {
        alert = { ...found, clearedAt: record.clearedAt };
      }
      // Likewise the onset of a drift, which leaves the window long before the alert does.
      if (record?.snapshot.onsetAt && record.snapshot.onsetAt !== alert.onsetAt) {
        alert = { ...alert, onsetAt: record.snapshot.onsetAt };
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
          snapshot: stripped(found), ...(baseline ? { baseline } : {}), ...(extremes ?? {}),
          firstSeen: nowIso, updatedAt: nowIso,
        });
      } else if (record.severity !== alert.severity || record.condition !== alert.condition || (record.clearedAt ?? '') !== (alert.clearedAt ?? '')) {
        const { clearedAt: _was, ...rest } = record;
        void _was;
        upserts.push({
          ...rest, severity: alert.severity, condition: alert.condition,
          ...(alert.clearedAt ? { clearedAt: alert.clearedAt } : {}),
          snapshot: stripped(alert), ...(extremes ?? {}), updatedAt: nowIso,
        });
      }
    }

    // Recorded alerts that detection no longer reports: their fault is not in
    // the telemetry any more. They stay listed (open until resolved).
    const registryOnly: Alert[] = [];
    for (const record of state.records) {
      const key = recordKey(record.scope, record.id);
      if (detectedKeys.has(key)) continue;
      // An unresolved alert of a removed run is dropped with its run.
      if (historyScopes.has(record.scope) && record.workflow !== 'resolved') continue;
      // History never collapses into the live run: it is listed beside it under an id of its own.
      const listedId = historyScopes.has(record.scope) || scopeOf.has(record.id) ? historyId(record.id, record.scope) : record.id;
      scopeOf.set(listedId, record.scope);
      storedIdOf.set(listedId, record.id);
      listedAs.set(key, listedId);
      let snapshot = listedId === record.id ? record.snapshot : { ...record.snapshot, id: listedId };
      if (record.condition === 'active') {
        // A record that cannot be written back (an earlier run's) gets a time that does not move.
        const writable = scopeFor(record.sensorId) === record.scope;
        snapshot = { ...snapshot, condition: 'cleared', clearedAt: writable ? nowIso : record.updatedAt };
        if (!degraded && writable) {
          upserts.push({ ...record, condition: 'cleared', clearedAt: nowIso, snapshot: stripped({ ...snapshot, id: record.id }), updatedAt: nowIso });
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
    for (const stored of state.actions) {
      const key = recordKey(stored.scope, stored.alertId);
      const listedId = detectedKeys.has(key) ? stored.alertId : listedAs.get(key);
      if (listedId === undefined) continue;
      const action = listedId === stored.alertId ? stored : { ...stored, alertId: listedId };
      visible.push(action);
      const list = actionsOf.get(listedId);
      if (list) list.push(action);
      else actionsOf.set(listedId, [action]);
    }

    // A live fault cannot be silenced for long: resolved while the fault is
    // present → re-raised 15 minutes later if it still is.
    const reraiseAt = new Map<string, string>();
    for (const alert of detected) {
      const scope = scopeOf.get(alert.id);
      const list = actionsOf.get(alert.id);
      if (scope === undefined || !list || alert.condition !== 'active' || deriveWorkflow(list) !== 'resolved') continue;
      let resolvedAt = 0;
      for (const a of list) if (a.action === 'resolve') resolvedAt = Math.max(resolvedAt, new Date(a.createdAt).getTime());
      const due = resolvedAt + RERAISE_AFTER_MS;
      if (now < due || degraded) {
        reraiseAt.set(alert.id, new Date(due).toISOString());
        continue;
      }
      const guard = `${buildingId}|${scope}|${alert.id}|${resolvedAt}`;
      if (reraising.has(guard)) continue;
      reraising.add(guard);
      try {
        // Only if that resolve is still the alert's last word: another instance may have re-raised it already.
        const reopen: NewAction = { buildingId, scope, alertId: alert.id, action: 'reopen', actor: RERAISE_ACTOR, note: RERAISE_NOTE, workflow: 'new' };
        const stored = deps.store.addActionUnlessActedSince
          ? await deps.store.addActionUnlessActedSince(reopen, new Date(resolvedAt).toISOString())
          : await deps.store.addAction(reopen);
        if (stored) {
          list.push(stored);
          visible.push(stored);
        } else {
          invalidate(buildingId);
        }
      } catch (err) {
        log('monitoring: could not re-raise alert', err);
        reraiseAt.set(alert.id, new Date(due).toISOString());
      } finally {
        reraising.delete(guard);
      }
    }

    const response = assembleAlerts(building, detected, visible, registryOnly, now);
    for (const alert of response.alerts) {
      const at = reraiseAt.get(alert.id);
      if (at && alert.workflow === 'resolved') alert.reraiseAt = at;
    }
    response.latestValues = entry.latest ?? (entry.latest = latestValues(series));
    response.realSensorIds = [...series.realSensorIds];
    // Sensors on stored readings, and generated sensors that have stopped delivering samples (a simulated offline sensor).
    const freshness = sensorFreshnessOf(series, now);
    if (series.reporting || Object.keys(freshness).length > 0) response.sensorFreshness = freshness;
    if (degraded) response.degraded = DEGRADED_MESSAGE;
    return { building, response, scopeOf, storedIdOf, actionsOf, historyScopes, degraded, evaluationMs };
  }

  /**
   * Read-only view for advisory features (early warnings): the building, the
   * very series the alert engine evaluates (same cache entry) and the sensors
   * that already have an alert. It reads the registry once and NEVER writes:
   * nothing is recorded, updated, re-raised or purged from here.
   */
  async function peek(
    buildingId: string,
    fullSimulation: SimulationState,
    now: number,
  ): Promise<{ building: BuildingConfig; series: BuildingSeries; alertSensorIds: Set<string> } | null> {
    const simulation = simulationFor(buildingId, fullSimulation);
    const entry = seriesFor(buildingId, simulation, now);
    const [loaded, state] = await Promise.all([
      entry.value,
      deps.store.load(buildingId, readableScopes(buildingId, simulation)).catch((): StoreState => ({ records: [], actions: [] })),
    ]);
    if (!loaded) return null;
    const { building, series } = loaded;
    const scopeFor = (sensorId: string) => sensorScope(buildingId, sensorId, simulation, series.realSensorIds);

    // The episodes detection must know about — the same selection `evaluate` makes.
    const known: KnownEpisode[] = [];
    for (const r of state.records) {
      if (scopeFor(r.sensorId) !== r.scope) continue;
      const clearedAt = r.clearedAt ? new Date(r.clearedAt).getTime() : undefined;
      if (r.condition === 'cleared' && clearedAt !== undefined && clearedAt < now - KNOWN_HORIZON_MS) continue;
      const seen = running.get(`${buildingId}|${r.scope}|${r.id}`);
      const peak = Math.max(r.peak ?? -Infinity, seen?.peak ?? -Infinity);
      const trough = Math.min(r.trough ?? Infinity, seen?.trough ?? Infinity);
      known.push({
        id: r.id,
        sensorId: r.sensorId,
        faultType: r.faultType,
        startedAt: new Date(r.startedAt).getTime(),
        detectedAt: new Date(r.detectedAt).getTime(),
        ...(r.condition === 'cleared' ? { clearedAt: clearedAt ?? new Date(r.updatedAt).getTime() } : {}),
        severity: r.severity,
        ...(r.baseline ? { baseline: r.baseline } : {}),
        ...(Number.isFinite(peak) ? { peak } : {}),
        ...(Number.isFinite(trough) ? { trough } : {}),
      });
    }
    const fingerprint = known.map((k) => `${k.id}|${k.severity}|${k.clearedAt ?? ''}`).sort().join('\n');
    let detection: DetectionResult;
    if (entry.memo && entry.memo.fingerprint === fingerprint) detection = entry.memo.result;
    else if (entry.peekMemo && entry.peekMemo.fingerprint === fingerprint) detection = entry.peekMemo.result;
    else {
      detection = runDetection(building, series, known, simulationHolds(building, simulation, series.realSensorIds));
      entry.peekMemo = { fingerprint, result: detection };
    }

    // A sensor "has an alert" while its fault is present, while a recorded alert
    // on it is unresolved, or when an alert was just detected and is not recorded yet.
    const alertSensorIds = new Set<string>();
    const recorded = new Set(state.records.map((r) => `${r.scope}|${r.id}`));
    for (const r of state.records) if (r.workflow !== 'resolved') alertSensorIds.add(r.sensorId);
    for (const a of detection.alerts) {
      if (a.condition === 'active' || !recorded.has(`${scopeFor(a.sensorId) ?? ''}|${a.id}`)) alertSensorIds.add(a.sensorId);
    }
    return { building, series, alertSensorIds };
  }

  return {
    peek,

    /** GET /api/alerts */
    async getAlerts(
      buildingId: string,
      simulation: SimulationState,
      now: number,
      /** Run ids of earlier simulation runs in this browser (`dt_sim_hist` cookie). */
      history: string[] = [],
    ): Promise<{ response: AlertsResponse; evaluationMs: number } | null> {
      const result = await evaluate(buildingId, simulation, now, history);
      return result ? { response: result.response, evaluationMs: result.evaluationMs } : null;
    },

    /** POST /api/alerts/actions */
    async applyAction(
      request: AlertActionRequest,
      simulation: SimulationState,
      now: number,
      history: string[] = [],
      /** The signed-in user behind the request; stored beside the typed `actor` name. */
      by: { userId?: string | null } = {},
    ): Promise<ActionResult> {
      const result = await evaluate(request.buildingId, simulation, now, history);
      if (!result) return { status: 'building-not-found' };
      const alert = result.response.alerts.find((a) => a.id === request.alertId);
      if (!alert) return { status: 'alert-not-found' };
      if (result.degraded) return { status: 'unavailable' };
      const scope = result.scopeOf.get(alert.id);
      if (scope === undefined) return { status: 'not-recordable' };
      // History is read-only apart from notes: reopening an alert of a removed run would only make it vanish.
      if (result.historyScopes.has(scope) && request.action !== 'note') return { status: 'not-recordable' };

      const past = result.actionsOf.get(alert.id) ?? [];
      // Actions that would not change anything are accepted without a new record.
      const workflow = deriveWorkflow(past);
      const noop =
        (request.action === 'acknowledge' && workflow !== 'new') ||
        (request.action === 'resolve' && workflow === 'resolved') ||
        (request.action === 'reopen' && workflow !== 'resolved');
      if (noop) return { status: 'ok', alert };
      if (past.length >= MAX_ACTIONS_PER_ALERT) return { status: 'too-many-actions' };

      try {
        const next = deriveWorkflow([...past, { action: request.action }]);
        const stored = await deps.store.addAction({
          buildingId: request.buildingId,
          scope,
          alertId: result.storedIdOf.get(alert.id) ?? alert.id,
          action: request.action,
          actor: request.actor,
          ...(by.userId ? { actorUserId: by.userId } : {}),
          ...(request.note ? { note: request.note } : {}),
          workflow: next,
        });
        invalidate(request.buildingId);
        purgeSometimes(now);
        const { reraiseAt: _previous, ...base } = alert;
        void _previous;
        const updated = withActions(base, [...past, { ...stored, alertId: alert.id }]);
        if (request.action === 'resolve' && updated.condition === 'active') {
          updated.reraiseAt = new Date(new Date(stored.createdAt).getTime() + RERAISE_AFTER_MS).toISOString();
        }
        return { status: 'ok', alert: updated };
      } catch (err) {
        log('monitoring: could not record action', err);
        return { status: 'unavailable' };
      }
    },
  };
}

export type MonitoringService = ReturnType<typeof createMonitoringService>;

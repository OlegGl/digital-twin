'use client';

/**
 * Client-side monitoring state shared by every page:
 *  - `useAlerts(buildingId)` — one polled copy of GET /api/alerts per building
 *  - `postAlertAction()` — operator actions, then an immediate refresh
 *  - `useSimulation()` — the `dt_sim` cookie (synthetic fault scenarios)
 *  - small helpers (`useNow`, `useStoredString`, `useBuilding`)
 *
 * Everything is an external store read through `useSyncExternalStore`, so
 * components never copy server state into their own state.
 */
import { useCallback, useEffect, useMemo, useState, useSyncExternalStore } from 'react';
import type { BuildingConfig } from '@/lib/buildingSchema';
import { useSession } from '@/lib/platform/client';
import {
  addToSimulationHistory,
  parseSimulation,
  parseSimulationHistory,
  serializeSimulation,
  startScenario,
  stopScenario,
} from './scenarios';
import {
  SIM_COOKIE,
  SIM_HISTORY_COOKIE,
  type Alert,
  type AlertActionRequest,
  type AlertsResponse,
  type ScenarioId,
  type SimulationState,
} from './types';

export const ALERTS_POLL_MS = 10_000;
/** A request that has not answered by then is abandoned and reported as an error. */
export const ALERTS_TIMEOUT_MS = 20_000;

// ─── Alerts store ────────────────────────────────────────────────────────────

export interface AlertsState {
  /** Last good response. Kept while a later poll fails (see `error` / `stale`). */
  data: AlertsResponse | null;
  /** Set when the most recent request failed. Never treat this as "all clear". */
  error: string | null;
  /** True until the first request for this building settles. */
  loading: boolean;
  /** Epoch ms of the last successful response. */
  updatedAt: number | null;
}

const EMPTY: AlertsState = { data: null, error: null, loading: true, updatedAt: null };
const IDLE: AlertsState = { data: null, error: null, loading: false, updatedAt: null };

interface Entry {
  state: AlertsState;
  listeners: Set<() => void>;
  timer: ReturnType<typeof setInterval> | null;
  /** Sequence number of the last request started. */
  seq: number;
  /** Sequence number of the newest response already shown. */
  applied: number;
  /** Responses of requests numbered at or below this are out of date (an action or simulator change came later). */
  obsolete: number;
  /** The request currently in flight, if any. */
  inflight: Promise<void> | null;
}

const entries = new Map<string, Entry>();

function entryFor(buildingId: string): Entry {
  let e = entries.get(buildingId);
  if (!e) {
    e = { state: EMPTY, listeners: new Set(), timer: null, seq: 0, applied: 0, obsolete: 0, inflight: null };
    entries.set(buildingId, e);
  }
  return e;
}

function setState(e: Entry, next: AlertsState) {
  e.state = next;
  e.listeners.forEach((l) => l());
}

function isAlertsResponse(v: unknown): v is AlertsResponse {
  if (!v || typeof v !== 'object') return false;
  const r = v as Partial<AlertsResponse>;
  return Array.isArray(r.alerts) && !!r.summary && typeof r.summary === 'object';
}

function timeoutSignal(ms: number): AbortSignal | undefined {
  return typeof AbortSignal !== 'undefined' && 'timeout' in AbortSignal ? AbortSignal.timeout(ms) : undefined;
}

/**
 * Fetch alerts once. A routine poll (`force` false) never stacks on a request
 * that is still in flight — a slow server is polled at its own pace instead of
 * every answer being thrown away. A forced load (after an operator action or a
 * simulator change) always starts a fresh request; of overlapping requests the
 * newest completed one is shown and nothing older can overwrite it.
 */
function load(buildingId: string, force = false): Promise<void> {
  const e = entryFor(buildingId);
  if (e.inflight && !force) return e.inflight;
  const seq = ++e.seq;
  const run = (async () => {
    try {
      const res = await fetch(`/api/alerts?buildingId=${encodeURIComponent(buildingId)}`, {
        cache: 'no-store',
        signal: timeoutSignal(ALERTS_TIMEOUT_MS),
      });
      if (!res.ok) throw new Error(`Alerts service answered ${res.status}`);
      const body: unknown = await res.json();
      if (!isAlertsResponse(body)) throw new Error('Alerts service sent an unexpected response');
      if (seq <= e.applied || seq <= e.obsolete) return;
      e.applied = seq;
      setState(e, {
        data: {
          ...body,
          sensorStatus: body.sensorStatus ?? {},
          structureStatus: body.structureStatus ?? {},
        },
        error: null,
        loading: false,
        updatedAt: Date.now(),
      });
    } catch (err) {
      // Only the latest request may report a failure; an older one failing is irrelevant.
      if (seq !== e.seq) return;
      const timedOut = err instanceof DOMException && (err.name === 'TimeoutError' || err.name === 'AbortError');
      setState(e, {
        ...e.state,
        error: timedOut
          ? `No answer from the alerts service within ${ALERTS_TIMEOUT_MS / 1000} s`
          : err instanceof Error
            ? err.message
            : 'Request failed',
        loading: false,
      });
    }
  })();
  const tracked = run.finally(() => {
    if (e.inflight === tracked) e.inflight = null;
  });
  e.inflight = tracked;
  return tracked;
}

/** Re-fetch alerts now — for one building, or for every building being watched. */
export function refreshAlerts(buildingId?: string): Promise<void> {
  if (buildingId) return load(buildingId, true);
  const active = [...entries.entries()].filter(([, e]) => e.listeners.size > 0).map(([id]) => id);
  return Promise.all(active.map((id) => load(id, true))).then(() => undefined);
}

function subscribeAlerts(buildingId: string, listener: () => void) {
  const e = entryFor(buildingId);
  e.listeners.add(listener);
  if (e.listeners.size === 1) {
    void load(buildingId);
    e.timer = setInterval(() => {
      if (typeof document === 'undefined' || document.visibilityState !== 'hidden') void load(buildingId);
    }, ALERTS_POLL_MS);
  }
  return () => {
    e.listeners.delete(listener);
    if (e.listeners.size === 0 && e.timer) {
      clearInterval(e.timer);
      e.timer = null;
    }
  };
}

if (typeof document !== 'undefined') {
  // Coming back to the tab: do not wait up to 10 s for fresh data.
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') void refreshAlerts();
  });
}

const noopSubscribe = () => () => {};

export interface UseAlerts extends AlertsState {
  /** Alerts whose workflow is not `resolved`, in the server's order (worst first). */
  open: Alert[];
  /** True when `error` is set but an earlier response is still being shown. */
  stale: boolean;
  refresh: () => Promise<void>;
}

/** Polls GET /api/alerts every 10 s while at least one component is mounted. */
export function useAlerts(buildingId: string | null | undefined): UseAlerts {
  const subscribe = useCallback(
    (l: () => void) => (buildingId ? subscribeAlerts(buildingId, l) : noopSubscribe()),
    [buildingId],
  );
  const state = useSyncExternalStore(
    subscribe,
    () => (buildingId ? entryFor(buildingId).state : IDLE),
    () => (buildingId ? EMPTY : IDLE),
  );
  const refresh = useCallback(
    () => (buildingId ? refreshAlerts(buildingId) : Promise.resolve()),
    [buildingId],
  );
  const open = useMemo(
    () => (state.data ? state.data.alerts.filter((a) => a.workflow !== 'resolved') : []),
    [state.data],
  );
  return { ...state, open, stale: !!state.error && !!state.data, refresh };
}

/** Send an operator action; the store is patched at once and then re-fetched. */
export async function postAlertAction(req: AlertActionRequest): Promise<Alert> {
  const res = await fetch('/api/alerts/actions', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(req),
  });
  let body: unknown = null;
  try {
    body = await res.json();
  } catch {
    // handled below
  }
  if (!res.ok) {
    const detail = body && typeof body === 'object' ? (body as { error?: unknown; message?: unknown }) : null;
    const text =
      typeof detail?.error === 'string' ? detail.error : typeof detail?.message === 'string' ? detail.message : '';
    const fallback =
      res.status === 409
        ? 'This action is not possible for the alert in its current state'
        : res.status === 503
          ? 'The alert store is unavailable — the action was not saved'
          : `Action failed (${res.status})`;
    // The alert may have changed under us (resolved elsewhere, re-raised): show the truth.
    void refreshAlerts(req.buildingId);
    throw new Error(text || fallback);
  }
  const alert = (body as { alert?: Alert } | null)?.alert;
  if (!alert) throw new Error('Action was accepted but no alert came back');

  const e = entries.get(req.buildingId);
  if (e?.state.data) {
    e.obsolete = e.seq; // anything requested before the action is out of date
    setState(e, {
      ...e.state,
      data: { ...e.state.data, alerts: e.state.data.alerts.map((a) => (a.id === alert.id ? alert : a)) },
    });
  }
  void refreshAlerts(req.buildingId);
  return alert;
}

// ─── Simulation cookie ───────────────────────────────────────────────────────

const simListeners = new Set<() => void>();

function readCookieRaw(name: string): string {
  if (typeof document === 'undefined') return '';
  const prefix = `${name}=`;
  for (const part of document.cookie.split(';')) {
    const c = part.trim();
    if (c.startsWith(prefix)) return c.slice(prefix.length);
  }
  return '';
}

const readSimCookieRaw = () => readCookieRaw(SIM_COOKIE);
const SIM_COOKIE_ATTRS = `path=/; max-age=${7 * 86400}; samesite=lax`;

/**
 * Remember the run ids of runs that are being replaced or removed, so the
 * resolved alerts of those runs stay under *Resolved* (`dt_sim_hist`).
 */
function rememberRuns(runIds: (string | undefined)[]): void {
  if (typeof document === 'undefined') return;
  const ids = runIds.filter((id): id is string => !!id);
  if (ids.length === 0) return;
  const history = addToSimulationHistory(parseSimulationHistory(readCookieRaw(SIM_HISTORY_COOKIE)), ids);
  document.cookie = `${SIM_HISTORY_COOKIE}=${encodeURIComponent(history.join(','))}; ${SIM_COOKIE_ATTRS}`;
}

export function readSimulation(): SimulationState {
  return parseSimulation(readSimCookieRaw());
}

export function writeSimulation(state: SimulationState): void {
  if (typeof document === 'undefined') return;
  const empty = Object.keys(state).length === 0;
  document.cookie = empty
    ? `${SIM_COOKIE}=; path=/; max-age=0; samesite=lax`
    : `${SIM_COOKIE}=${serializeSimulation(state)}; ${SIM_COOKIE_ATTRS}`;
  // Tell the server which runs were started or stopped (permission check, audit trail, and so
  // that roles without the simulator are shown these runs). The cookie above stays the source of truth.
  void fetch('/api/simulator', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ simulation: state }),
    keepalive: true,
  }).catch(() => {});
  simListeners.forEach((l) => l());
  // Every API sees the new simulated world from the next request on; answers
  // to requests made in the old world must not be shown.
  for (const e of entries.values()) e.obsolete = e.seq;
  void refreshAlerts();
}

function subscribeSim(listener: () => void) {
  simListeners.add(listener);
  // Another tab (or a test) may change the cookie — notice it without a reload.
  const timer = setInterval(listener, 2_000);
  return () => {
    simListeners.delete(listener);
    clearInterval(timer);
  };
}

export interface UseSimulation {
  state: SimulationState;
  /** Number of scenarios whose fault is still present. */
  runningCount: number;
  start: (id: ScenarioId) => void;
  /**
   * Start a scenario with its onset only `minutesAgo` back instead of the
   * scenario's own backdate — recent enough that its alert has not fired yet,
   * so the early warning that precedes it can be watched. The scenario itself
   * (sensor, behaviour, rule) is unchanged.
   */
  startRecent: (id: ScenarioId, minutesAgo: number) => void;
  stop: (id: ScenarioId) => void;
  reset: () => void;
}

export function useSimulation(): UseSimulation {
  // The raw cookie string is the snapshot: stable while nothing changes.
  const raw = useSyncExternalStore(subscribeSim, readSimCookieRaw, () => '');
  const state = useMemo(() => parseSimulation(raw), [raw]);
  const runningCount = useMemo(
    () => Object.values(state).filter((r) => r && r.endedAt === undefined).length,
    [state],
  );
  const start = useCallback((id: ScenarioId) => {
    const current = readSimulation();
    rememberRuns([current[id]?.runId]); // starting over an earlier run of the same scenario
    writeSimulation(startScenario(current, id, Date.now()));
  }, []);
  const startRecent = useCallback((id: ScenarioId, minutesAgo: number) => {
    const current = readSimulation();
    rememberRuns([current[id]?.runId]);
    const now = Date.now();
    const next = startScenario(current, id, now);
    const run = next[id];
    if (run) next[id] = { ...run, startedAt: now - Math.max(0, minutesAgo) * 60_000 };
    writeSimulation(next);
  }, []);
  const stop = useCallback((id: ScenarioId) => writeSimulation(stopScenario(readSimulation(), id, Date.now())), []);
  const reset = useCallback(() => {
    rememberRuns(Object.values(readSimulation()).map((run) => run?.runId));
    writeSimulation({});
    // "Reset all" also clears the test data these runs left behind: their simulated incidents and the
    // test work orders raised for them (the server takes the runs from this browser's simulator cookies).
    void fetch('/api/simulator', { method: 'DELETE', keepalive: true }).catch(() => {});
  }, []);
  return { state, runningCount, start, startRecent, stop, reset };
}

// ─── Clock ───────────────────────────────────────────────────────────────────

const CLOCK_STEP_MS = 15_000;
let clockNow = Date.now();
const clockListeners = new Set<() => void>();
let clockTimer: ReturnType<typeof setInterval> | null = null;

function subscribeClock(listener: () => void) {
  clockListeners.add(listener);
  if (!clockTimer) {
    clockNow = Date.now();
    clockTimer = setInterval(() => {
      clockNow = Date.now();
      clockListeners.forEach((l) => l());
    }, CLOCK_STEP_MS);
  }
  return () => {
    clockListeners.delete(listener);
    if (clockListeners.size === 0 && clockTimer) {
      clearInterval(clockTimer);
      clockTimer = null;
    }
  };
}

/**
 * "Now" for durations shown next to alert text: the time of the evaluation the
 * alerts came from, so "for 36 min" in the UI matches the same phrase generated
 * by the server. Falls back to the local clock before data arrives.
 */
export function useAlertsNow(alerts: Pick<AlertsState, 'data'>): number {
  const local = useNow();
  const t = alerts.data ? Date.parse(alerts.data.generatedAt) : NaN;
  return Number.isNaN(t) ? local : t;
}

/** A shared "now" (epoch ms) that ticks every 15 s — for "started 12 min ago". */
export function useNow(): number {
  return useSyncExternalStore(subscribeClock, () => clockNow, () => 0);
}

// ─── localStorage-backed strings ─────────────────────────────────────────────

const storageListeners = new Set<() => void>();

function subscribeStorage(listener: () => void) {
  storageListeners.add(listener);
  window.addEventListener('storage', listener);
  return () => {
    storageListeners.delete(listener);
    window.removeEventListener('storage', listener);
  };
}

function readStored(key: string): string | null {
  try {
    return window.localStorage.getItem(key);
  } catch {
    return null;
  }
}

/** A string kept in localStorage (null when never set). */
export function useStoredString(key: string): [string | null, (value: string) => void] {
  const value = useSyncExternalStore(subscribeStorage, () => readStored(key), () => null);
  const set = useCallback(
    (next: string) => {
      try {
        window.localStorage.setItem(key, next);
      } catch {
        // storage unavailable — the value simply is not remembered
      }
      storageListeners.forEach((l) => l());
    },
    [key],
  );
  return [value, set];
}

export const OPERATOR_KEY = 'dt-operator-name';
/** Which signed-in user typed the remembered name (`User.id`), so it is not offered to the next person on this browser. */
export const OPERATOR_OWNER_KEY = 'dt-operator-name-user';
export const DEFAULT_OPERATOR = 'Operator';

/**
 * Pure: what the "Your name" box shows and what is recorded with an action.
 * A name the person typed (and that is remembered for them) wins; with none,
 * it is the signed-in user's display name; "Operator" only when nobody is known.
 * A name remembered for ANOTHER signed-in user is ignored; one remembered
 * before owners were recorded (no owner) is kept.
 */
export function operatorName(
  stored: string | null,
  storedOwner: string | null,
  user: { id: string; name: string } | null,
): { value: string; actor: string } {
  const mine = stored !== null && (storedOwner === null || !user || storedOwner === user.id) ? stored : null;
  const fallback = user?.name.trim() || DEFAULT_OPERATOR;
  const value = mine ?? user?.name ?? '';
  return { value, actor: value.trim() || fallback };
}

/** The name recorded with alert actions: see `operatorName`. `setName` remembers what was typed, for this user. */
export function useOperatorName(): { value: string; actor: string; placeholder: string; setName: (name: string) => void } {
  const { session } = useSession();
  const [stored, setStored] = useStoredString(OPERATOR_KEY);
  const [owner, setOwner] = useStoredString(OPERATOR_OWNER_KEY);
  const user = session ? { id: session.user.id, name: session.user.name } : null;
  const userId = user?.id ?? null;
  const setName = (name: string) => {
    setStored(name);
    if (userId) setOwner(userId);
  };
  return { ...operatorName(stored, owner, user), placeholder: user?.name || DEFAULT_OPERATOR, setName };
}

// ─── Building config (cached per id) ─────────────────────────────────────────

const buildingCache = new Map<string, Promise<BuildingConfig | null>>();

function fetchBuilding(id: string): Promise<BuildingConfig | null> {
  let p = buildingCache.get(id);
  if (!p) {
    p = fetch(`/api/buildings/${encodeURIComponent(id)}`)
      .then((r) => (r.ok ? (r.json() as Promise<BuildingConfig>) : null))
      .catch(() => null);
    buildingCache.set(id, p);
    // Do not cache a failure.
    void p.then((b) => {
      if (!b) buildingCache.delete(id);
    });
  }
  return p;
}

/** The building's configuration (names of sensors, floors, structures, MEP nodes). */
export function useBuilding(id: string | null | undefined): BuildingConfig | null {
  const [loaded, setLoaded] = useState<{ id: string; config: BuildingConfig | null } | null>(null);
  useEffect(() => {
    if (!id) return;
    let stale = false;
    void fetchBuilding(id).then((config) => {
      if (!stale) setLoaded({ id, config });
    });
    return () => {
      stale = true;
    };
  }, [id]);
  return loaded && loaded.id === id ? loaded.config : null;
}

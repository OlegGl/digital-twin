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
import {
  parseSimulation,
  serializeSimulation,
  startScenario,
  stopScenario,
} from './scenarios';
import {
  SIM_COOKIE,
  type Alert,
  type AlertActionRequest,
  type AlertsResponse,
  type ScenarioId,
  type SimulationState,
} from './types';

export const ALERTS_POLL_MS = 10_000;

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
  seq: number;
}

const entries = new Map<string, Entry>();

function entryFor(buildingId: string): Entry {
  let e = entries.get(buildingId);
  if (!e) {
    e = { state: EMPTY, listeners: new Set(), timer: null, seq: 0 };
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

async function load(buildingId: string): Promise<void> {
  const e = entryFor(buildingId);
  const seq = ++e.seq;
  try {
    const res = await fetch(`/api/alerts?buildingId=${encodeURIComponent(buildingId)}`, { cache: 'no-store' });
    if (!res.ok) throw new Error(`Alerts service answered ${res.status}`);
    const body: unknown = await res.json();
    if (!isAlertsResponse(body)) throw new Error('Alerts service sent an unexpected response');
    if (seq !== e.seq) return; // a newer request is in flight — its answer wins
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
    if (seq !== e.seq) return;
    setState(e, {
      ...e.state,
      error: err instanceof Error ? err.message : 'Request failed',
      loading: false,
    });
  }
}

/** Re-fetch alerts now — for one building, or for every building being watched. */
export function refreshAlerts(buildingId?: string): Promise<void> {
  if (buildingId) return load(buildingId);
  const active = [...entries.entries()].filter(([, e]) => e.listeners.size > 0).map(([id]) => id);
  return Promise.all(active.map(load)).then(() => undefined);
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
    const message =
      body && typeof body === 'object' && typeof (body as { error?: unknown }).error === 'string'
        ? (body as { error: string }).error
        : `Action failed (${res.status})`;
    throw new Error(message);
  }
  const alert = (body as { alert?: Alert } | null)?.alert;
  if (!alert) throw new Error('Action was accepted but no alert came back');

  const e = entries.get(req.buildingId);
  if (e?.state.data) {
    e.seq++; // discard any poll that started before the action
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

function readSimCookieRaw(): string {
  if (typeof document === 'undefined') return '';
  const prefix = `${SIM_COOKIE}=`;
  for (const part of document.cookie.split(';')) {
    const c = part.trim();
    if (c.startsWith(prefix)) return c.slice(prefix.length);
  }
  return '';
}

export function readSimulation(): SimulationState {
  return parseSimulation(readSimCookieRaw());
}

export function writeSimulation(state: SimulationState): void {
  if (typeof document === 'undefined') return;
  const empty = Object.keys(state).length === 0;
  document.cookie = empty
    ? `${SIM_COOKIE}=; path=/; max-age=0; samesite=lax`
    : `${SIM_COOKIE}=${serializeSimulation(state)}; path=/; max-age=${7 * 86400}; samesite=lax`;
  simListeners.forEach((l) => l());
  // Every API sees the new simulated world from the next request on.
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
  const start = useCallback((id: ScenarioId) => writeSimulation(startScenario(readSimulation(), id, Date.now())), []);
  const stop = useCallback((id: ScenarioId) => writeSimulation(stopScenario(readSimulation(), id, Date.now())), []);
  const reset = useCallback(() => writeSimulation({}), []);
  return { state, runningCount, start, stop, reset };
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
export const DEFAULT_OPERATOR = 'Operator';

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

'use client';

/**
 * Incidents and work orders for client components: polling hooks and the calls
 * behind the buttons. The server checks every permission again.
 */
import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react';
import type { TechAction } from '@/lib/maintenance/serviceCore';
import type { WorkOrderPriority } from '@/lib/platform';
import type { TechJob } from './job';
import type { IncidentDetailView, IncidentsResponse, WorkOrderSummary } from './types';

async function call<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, { cache: 'no-store', credentials: 'same-origin', ...init, headers: { 'Content-Type': 'application/json', ...(init?.headers ?? {}) } });
  const body = (await res.json().catch(() => null)) as (T & { error?: string }) | null;
  if (!res.ok) throw new Error(body?.error ?? `The server answered ${res.status}`);
  return body as T;
}

export interface Loadable<T> {
  data: T | null;
  error: string | null;
  loading: boolean;
  refresh: () => Promise<void>;
}

/**
 * Loads `url` now, whenever `refreshKey` changes, and every `everyMs` (when
 * given). Keeps showing the last answer while a newer one is on its way or failed.
 */
function useLoad<T>(url: string | null, refreshKey: string, everyMs?: number): Loadable<T> {
  const [state, setState] = useState<{ url: string; data: T | null; error: string | null } | null>(null);
  const latest = useRef(0);
  const fetchInto = useCallback(
    (target: string) => {
      const ticket = ++latest.current;
      return call<T>(target).then(
        (data) => {
          if (ticket === latest.current) setState({ url: target, data, error: null });
        },
        (err: unknown) => {
          if (ticket !== latest.current) return;
          const error = err instanceof Error ? err.message : 'Request failed';
          setState((prev) => ({ url: target, data: prev && prev.url === target ? prev.data : null, error }));
        },
      );
    },
    [],
  );
  useEffect(() => {
    if (!url) return;
    void fetchInto(url);
    if (!everyMs) return;
    const timer = setInterval(() => void fetchInto(url), everyMs);
    return () => clearInterval(timer);
  }, [url, refreshKey, everyMs, fetchInto]);
  const refresh = useCallback(() => (url ? fetchInto(url) : Promise.resolve()), [url, fetchInto]);
  const current = state && state.url === url ? state : null;
  return { data: current?.data ?? null, error: current?.error ?? null, loading: !!url && !current, refresh };
}

/** The building's incidents; follows the alerts poll through `refreshKey` (the alerts response's `generatedAt`). */
export function useIncidents(buildingId: string | null | undefined, refreshKey = ''): Loadable<IncidentsResponse> {
  return useLoad<IncidentsResponse>(buildingId ? `/api/incidents?buildingId=${encodeURIComponent(buildingId)}` : null, refreshKey);
}

export function useIncident(id: string | null | undefined, buildingId: string | null | undefined, refreshKey = ''): Loadable<{ incident: IncidentDetailView }> {
  const query = buildingId ? `?buildingId=${encodeURIComponent(buildingId)}` : '';
  return useLoad<{ incident: IncidentDetailView }>(id ? `/api/incidents/${encodeURIComponent(id)}${query}` : null, refreshKey);
}

export const patchIncident = (id: string, patch: { status?: string; title?: string; summary?: string | null; note?: string }) =>
  call<{ incident: IncidentDetailView }>(`/api/incidents/${encodeURIComponent(id)}`, { method: 'PATCH', body: JSON.stringify(patch) });

export const dispatchIncident = (id: string, input: { title: string; description: string; priority: WorkOrderPriority; assigneeUserId: string }) =>
  call<{ incident: IncidentDetailView }>(`/api/incidents/${encodeURIComponent(id)}/dispatch`, { method: 'POST', body: JSON.stringify(input) });

export const openIncidentFromWarning = (buildingId: string, sensorId: string) =>
  call<{ incident: IncidentDetailView }>('/api/incidents', { method: 'POST', body: JSON.stringify({ buildingId, fromPrediction: { sensorId } }) });

export interface TechnicianOption {
  id: string;
  name: string;
}

/** Who a work order can be sent to. Only asked for when `enabled` (the role may dispatch). */
export function useTechnicians(enabled: boolean): Loadable<{ technicians: TechnicianOption[] }> {
  return useLoad<{ technicians: TechnicianOption[] }>(enabled ? '/api/workorders/assignees' : null, '');
}

const WORK_POLL_MS = 15_000;

/** Work orders: "me", a user id, or everyone's (null). Polled, because the technician's phone has no alerts poll to follow. */
export function useWorkOrders(assignee: string | null, enabled = true): Loadable<{ workOrders: WorkOrderSummary[]; userId: string }> {
  return useLoad<{ workOrders: WorkOrderSummary[]; userId: string }>(
    enabled ? `/api/workorders${assignee ? `?assignee=${encodeURIComponent(assignee)}` : ''}` : null,
    '',
    WORK_POLL_MS,
  );
}

export function useJob(id: string | null | undefined): Loadable<{ job: TechJob }> {
  return useLoad<{ job: TechJob }>(id ? `/api/workorders/${encodeURIComponent(id)}` : null, '', WORK_POLL_MS);
}

export const postJobAction = (id: string, action: TechAction) =>
  call<{ job: TechJob }>(`/api/workorders/${encodeURIComponent(id)}`, { method: 'POST', body: JSON.stringify(action) });

/** Link to the incident on the alerts page. */
export const incidentHref = (id: string) => `/alerts?incident=${encodeURIComponent(id)}`;
/** Link to the 3D view focused on the incident (the 3D side reads `?incident=`). */
export const incidentSceneHref = (id: string) => `/?incident=${encodeURIComponent(id)}`;

const LARGE = '(min-width: 1024px)';
const subscribeLarge = (listener: () => void) => {
  const query = window.matchMedia(LARGE);
  query.addEventListener('change', listener);
  return () => query.removeEventListener('change', listener);
};

/** True on screens at least `lg` wide; null while rendering on the server. */
export function useIsLarge(): boolean | null {
  return useSyncExternalStore<boolean | null>(subscribeLarge, () => window.matchMedia(LARGE).matches, () => null);
}

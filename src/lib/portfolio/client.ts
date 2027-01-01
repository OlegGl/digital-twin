'use client';

/**
 * One polled copy of GET /api/portfolio shared by every component on the page
 * (the bell, the building selector, the banners), and the hook that makes a
 * link open on the building it is about.
 */
import { useEffect, useRef, useSyncExternalStore } from 'react';
import { selectionChanges, useSelectedBuildingId } from '@/lib/buildingStore';
import type { LocateResponse, PortfolioResponse } from './types';

export const PORTFOLIO_POLL_MS = 15_000;

export interface PortfolioState {
  data: PortfolioResponse | null;
  /** Set when the latest request failed. Never read this as "all clear". */
  error: string | null;
}

let state: PortfolioState = { data: null, error: null };
const listeners = new Set<() => void>();
let timer: ReturnType<typeof setInterval> | null = null;
let inflight: Promise<void> | null = null;

function set(next: PortfolioState) {
  state = next;
  listeners.forEach((l) => l());
}

/** Fetch now. Requests never stack: a call while one is in flight joins it. */
export function refreshPortfolio(): Promise<void> {
  if (inflight) return inflight;
  inflight = (async () => {
    try {
      const res = await fetch('/api/portfolio', { cache: 'no-store', credentials: 'same-origin' });
      if (!res.ok) throw new Error(`The locations service answered ${res.status}`);
      const body = (await res.json()) as PortfolioResponse;
      if (!Array.isArray(body?.locations)) throw new Error('The locations service sent an unexpected response');
      set({ data: body, error: null });
    } catch (err) {
      // Keep the last good answer on screen, but say that it may be out of date.
      set({ data: state.data, error: err instanceof Error ? err.message : 'Request failed' });
    } finally {
      inflight = null;
    }
  })();
  return inflight;
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  if (listeners.size === 1) {
    void refreshPortfolio();
    timer = setInterval(() => {
      if (typeof document === 'undefined' || document.visibilityState === 'visible') void refreshPortfolio();
    }, PORTFOLIO_POLL_MS);
  }
  return () => {
    listeners.delete(listener);
    if (listeners.size === 0 && timer) {
      clearInterval(timer);
      timer = null;
    }
  };
}

const SERVER: PortfolioState = { data: null, error: null };

/** Every location of the organisation with its open alerts. `refreshKey` changing fetches at once. */
export function usePortfolio(refreshKey?: string | number): PortfolioState {
  const current = useSyncExternalStore(subscribe, () => state, () => SERVER);
  useEffect(() => {
    if (refreshKey !== undefined) void refreshPortfolio();
  }, [refreshKey]);
  return current;
}

/** The parts of an address that say what it is about. */
const SUBJECT_PARAMS = ['building', 'incident', 'alert', 'sensor', 'warning', 'node'] as const;

/** The query that asks which building an address is about, or null when the address names nothing. */
export function locateQuery(search: string): string | null {
  const params = new URLSearchParams(search);
  const out = new URLSearchParams();
  for (const key of SUBJECT_PARAMS) {
    const value = params.get(key)?.trim();
    if (value) out.set(key, value);
  }
  return [...out.keys()].length > 0 ? out.toString() : null;
}

/**
 * Opens a link on the building it is about. A link to a point, an alert, a
 * piece of equipment or an incident (`/?sensor=…`, `/alerts?alert=…`) does not
 * say which building it belongs to; without this it opens on whichever
 * building was looked at last in this browser, and shows nothing. Each address
 * is asked about once; a link that matches no building of the organisation
 * leaves the selection alone, and so does switching building by hand afterwards.
 *
 * The address is read from the window after each render rather than through
 * `useSearchParams`, which would force every page under the top bar out of
 * static rendering.
 */
export function useBuildingFromAddress(): void {
  const [, setSelectedId] = useSelectedBuildingId();
  const asked = useRef<string | null>(null);
  useEffect(() => {
    const query = locateQuery(window.location.search);
    const key = `${window.location.pathname}?${query ?? ''}`;
    if (asked.current === key) return;
    asked.current = key;
    if (!query) return;
    const changesWhenAsked = selectionChanges();
    fetch(`/api/portfolio/locate?${query}`, { cache: 'no-store', credentials: 'same-origin' })
      .then((res) => (res.ok ? (res.json() as Promise<LocateResponse>) : null))
      .then((body) => {
        // Still the same address, and no building chosen since the question was asked: the answer is
        // not applied to a page the user has already left, nor over a choice they made meanwhile.
        if (asked.current === key && selectionChanges() === changesWhenAsked && body?.buildingId) setSelectedId(body.buildingId);
      })
      .catch(() => {});
  });
}

'use client';

/**
 * Client side of costing. The browser fetches the tenant's cost book once per
 * page (GET /api/costs/book — refused without `financials.view`) and computes
 * estimates from it with the pure estimators, so showing a dollar range on a
 * card costs no further request. Nothing is fetched until the session says
 * the user may see financial figures.
 */
import { useEffect, useState } from 'react';
import { useSession } from '@/lib/platform/client';
import type { CostSummary } from './summary';
import type { CostBook, Rate } from './types';

const books = new Map<string, Promise<CostBook>>();

async function getJson<T>(url: string): Promise<T> {
  const res = await fetch(url, { cache: 'no-store', credentials: 'same-origin' });
  if (!res.ok) throw new Error(`${url} → ${res.status}`);
  return (await res.json()) as T;
}

function loadBook(buildingId: string): Promise<CostBook> {
  let hit = books.get(buildingId);
  if (!hit) {
    hit = getJson<CostBook>(`/api/costs/book?buildingId=${encodeURIComponent(buildingId)}`).catch((err) => {
      books.delete(buildingId);
      throw err;
    });
    books.set(buildingId, hit);
  }
  return hit;
}

/** Forget fetched books (after an edit in the admin page). */
export function resetCostBooks(): void {
  books.clear();
}

export interface UseCostBook {
  /** null until loaded, when the user may not see financial figures, or when the request failed. */
  book: CostBook | null;
  /** Whether the user may see dollar figures at all. False while the session is loading. */
  allowed: boolean;
  /** Whether the user may edit tariffs and assumptions. */
  canEdit: boolean;
}

export function useCostBook(buildingId: string | null | undefined): UseCostBook {
  const { can } = useSession();
  const allowed = can('financials.view');
  const [loaded, setLoaded] = useState<{ buildingId: string; book: CostBook } | null>(null);
  useEffect(() => {
    if (!allowed || !buildingId) return;
    let live = true;
    loadBook(buildingId).then(
      (book) => live && setLoaded({ buildingId, book }),
      () => undefined,
    );
    return () => {
      live = false;
    };
  }, [allowed, buildingId]);
  return { book: allowed && loaded && loaded.buildingId === buildingId ? loaded.book : null, allowed, canEdit: can('costs.edit') };
}

export const SUMMARY_REFRESH_MS = 5 * 60_000;

export interface UseCostSummary {
  data: CostSummary | null;
  allowed: boolean;
  canEdit: boolean;
  error: string | null;
}

/** GET /api/costs/summary, re-fetched whenever `refreshKey` changes (pass something that changes with the set of alerts). */
export function useCostSummary(buildingId: string | null | undefined, days: number, refreshKey = ''): UseCostSummary {
  const { can } = useSession();
  const allowed = can('financials.view');
  const [loaded, setLoaded] = useState<{ key: string; data: CostSummary | null; error: string | null } | null>(null);
  const key = `${buildingId}|${days}`;
  // Cost accrues with time even when no alert changes: ask again every few minutes.
  const [tick, setTick] = useState(0);
  useEffect(() => {
    const timer = setInterval(() => setTick((t) => t + 1), SUMMARY_REFRESH_MS);
    return () => clearInterval(timer);
  }, []);
  useEffect(() => {
    if (!allowed || !buildingId) return;
    let live = true;
    getJson<CostSummary>(`/api/costs/summary?buildingId=${encodeURIComponent(buildingId)}&days=${days}`).then(
      (data) => live && setLoaded({ key, data, error: null }),
      (err: unknown) => live && setLoaded((prev) => ({ key, data: prev && prev.key === key ? prev.data : null, error: err instanceof Error ? err.message : 'Request failed' })),
    );
    return () => {
      live = false;
    };
  }, [allowed, buildingId, days, key, refreshKey, tick]);
  const current = loaded && loaded.key === key ? loaded : null;
  return { data: allowed ? current?.data ?? null : null, allowed, canEdit: can('costs.edit'), error: current?.error ?? null };
}

// ─── admin page ──────────────────────────────────────────────────────────────

export interface RateEditInput {
  key: string;
  value: number;
  low: number;
  high: number;
  origin: 'configured' | 'real';
  reference?: string | null;
  notes?: string | null;
  effectiveFrom?: string | null;
}

const pathOf = (source: Rate['source']) => `/api/costs/${source === 'tariff' ? 'tariffs' : 'assumptions'}`;

async function send(source: Rate['source'], method: 'PUT' | 'POST', body: unknown): Promise<Rate> {
  const res = await fetch(pathOf(source), {
    method, credentials: 'same-origin', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
  });
  const json = (await res.json().catch(() => ({}))) as { rate?: Rate; error?: string };
  if (!res.ok || !json.rate) throw new Error(json.error ?? `Could not save (${res.status})`);
  resetCostBooks();
  return json.rate;
}

export const saveRate = (source: Rate['source'], edit: RateEditInput) => send(source, 'PUT', edit);
export const resetRateToDefault = (source: Rate['source'], key: string) => send(source, 'POST', { action: 'reset', key });

export async function fetchRates(): Promise<{ tariffs: Rate[]; assumptions: Rate[]; degraded?: string }> {
  const [t, a] = await Promise.all([
    getJson<{ tariffs: Rate[]; degraded?: string }>('/api/costs/tariffs'),
    getJson<{ assumptions: Rate[]; degraded?: string }>('/api/costs/assumptions'),
  ]);
  return { tariffs: t.tariffs, assumptions: a.assumptions, ...(t.degraded || a.degraded ? { degraded: t.degraded ?? a.degraded } : {}) };
}

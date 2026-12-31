'use client';

/**
 * Client-side early warnings: GET /api/predictions for a building and the
 * expected line for one sensor's chart. Both re-fetch whenever `refreshKey`
 * changes — pass the `generatedAt` of the alerts poll, so warnings stay in
 * step with the alerts (and with the fault simulator, which refreshes alerts).
 */
import { useEffect, useState } from 'react';
import type { ExpectedSeriesResponse, PredictionsResponse } from './types';

export interface PredictionsState {
  data: PredictionsResponse | null;
  /** Set when the latest request failed (an earlier answer may still be in `data`). */
  error: string | null;
  loading: boolean;
}

export function usePredictions(buildingId: string | null | undefined, refreshKey = ''): PredictionsState {
  const [loaded, setLoaded] = useState<{ buildingId: string; data: PredictionsResponse | null; error: string | null } | null>(null);

  useEffect(() => {
    if (!buildingId) return;
    let stale = false;
    fetch(`/api/predictions?buildingId=${encodeURIComponent(buildingId)}`, { cache: 'no-store' })
      .then((r) => (r.ok ? (r.json() as Promise<PredictionsResponse>) : Promise.reject(new Error(`Early-warning service answered ${r.status}`))))
      .then((data) => {
        if (!stale && Array.isArray(data?.predictions)) setLoaded({ buildingId, data, error: null });
      })
      .catch((err: unknown) => {
        if (stale) return;
        const error = err instanceof Error ? err.message : 'Request failed';
        setLoaded((prev) => ({ buildingId, data: prev && prev.buildingId === buildingId ? prev.data : null, error }));
      });
    return () => {
      stale = true;
    };
  }, [buildingId, refreshKey]);

  const current = loaded && loaded.buildingId === buildingId ? loaded : null;
  return { data: current?.data ?? null, error: current?.error ?? null, loading: !!buildingId && !current };
}

/** Charts longer than this do not get an expected line: their points are whole-interval buckets already. */
export const EXPECTED_MAX_RANGE_MS = 24 * 3_600_000;

/**
 * Expected line, normal band and (when the point has an early warning) the
 * projection for one sensor between `from` and `to`. `null` until it has loaded,
 * when it cannot be given, or when it is switched off (`buildingId` empty).
 */
export function useExpected(
  buildingId: string | null | undefined,
  sensorId: string,
  from: number | undefined,
  to: number | undefined,
  intervalMinutes: number,
  refreshKey = '',
): ExpectedSeriesResponse | null {
  const [loaded, setLoaded] = useState<{ key: string; data: ExpectedSeriesResponse } | null>(null);
  const enabled = !!buildingId && from !== undefined && to !== undefined && to - from <= EXPECTED_MAX_RANGE_MS;
  // The window slides with the clock; the previous answer stays up until the next one arrives.
  const key = enabled ? `${buildingId}|${sensorId}|${to! - from!}|${intervalMinutes}` : '';

  useEffect(() => {
    if (!key || !buildingId || from === undefined || to === undefined) return;
    let stale = false;
    const url =
      `/api/predictions/expected?buildingId=${encodeURIComponent(buildingId)}&sensorId=${encodeURIComponent(sensorId)}` +
      `&from=${new Date(from).toISOString()}&to=${new Date(to).toISOString()}&interval=${intervalMinutes}`;
    fetch(url, { cache: 'no-store' })
      .then((r) => (r.ok ? (r.json() as Promise<ExpectedSeriesResponse>) : Promise.reject(new Error(String(r.status)))))
      .then((data) => {
        if (!stale && Array.isArray(data?.points)) setLoaded({ key, data });
      })
      .catch(() => {
        // The chart simply stays without an expected line.
      });
    return () => {
      stale = true;
    };
  }, [key, buildingId, sensorId, from, to, intervalMinutes, refreshKey]);

  return loaded && loaded.key === key ? loaded.data : null;
}

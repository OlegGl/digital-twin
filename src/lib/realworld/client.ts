'use client';

import { useEffect, useState } from 'react';
import type { RealWorldResponse } from './types';

export interface RealWorldState {
  data: RealWorldResponse | null;
  /** True when this building has no real-world sources configured. */
  unsupported: boolean;
  error: string | null;
  loading: boolean;
}

/** Real-world data for a building, refreshed every two minutes while the page is open. */
export function useRealWorld(buildingId: string | null | undefined): RealWorldState {
  const [state, setState] = useState<RealWorldState>({ data: null, unsupported: false, error: null, loading: true });

  useEffect(() => {
    if (!buildingId) return;
    let stale = false;
    const load = async () => {
      try {
        const res = await fetch(`/api/realworld?buildingId=${encodeURIComponent(buildingId)}`);
        if (stale) return;
        if (res.status === 404) {
          setState({ data: null, unsupported: true, error: null, loading: false });
          return;
        }
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const data = (await res.json()) as RealWorldResponse;
        if (!stale) setState({ data, unsupported: false, error: null, loading: false });
      } catch (err) {
        if (!stale) setState((s) => ({ ...s, error: err instanceof Error ? err.message : 'Failed to load', loading: false }));
      }
    };
    setState({ data: null, unsupported: false, error: null, loading: true });
    load();
    const timer = setInterval(load, 120_000);
    return () => {
      stale = true;
      clearInterval(timer);
    };
  }, [buildingId]);

  return state;
}

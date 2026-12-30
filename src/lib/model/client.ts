'use client';

import { useEffect, useState } from 'react';
import type { ModelResponse } from './index';

export interface ModelState {
  data: ModelResponse | null;
  /** True when this building has no behaviour model. */
  unsupported: boolean;
  error: string | null;
  loading: boolean;
}

/** The behaviour model for a building, refreshed every five minutes while the page is open. */
export function useModel(buildingId: string | null | undefined, hours = 24): ModelState {
  const [state, setState] = useState<ModelState>({ data: null, unsupported: false, error: null, loading: true });

  useEffect(() => {
    if (!buildingId) return;
    let stale = false;
    const load = async () => {
      try {
        const res = await fetch(`/api/model?buildingId=${encodeURIComponent(buildingId)}&hours=${hours}`);
        if (stale) return;
        if (res.status === 404) {
          setState({ data: null, unsupported: true, error: null, loading: false });
          return;
        }
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const data = (await res.json()) as ModelResponse;
        if (!stale) setState({ data, unsupported: false, error: null, loading: false });
      } catch (err) {
        if (!stale) setState((s) => ({ ...s, error: err instanceof Error ? err.message : 'Failed to load', loading: false }));
      }
    };
    setState({ data: null, unsupported: false, error: null, loading: true });
    load();
    const timer = setInterval(load, 300_000);
    return () => {
      stale = true;
      clearInterval(timer);
    };
  }, [buildingId, hours]);

  return state;
}

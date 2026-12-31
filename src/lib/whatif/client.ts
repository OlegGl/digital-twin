'use client';

import { useEffect, useState } from 'react';
import type { WhatIfChanges } from './changes';
import type { EquipmentOption } from './dependencies';
import type { WhatIfResponse } from './types';

export interface WhatIfState {
  data: WhatIfResponse | null;
  /** True when this building has no behaviour model to ask. */
  unsupported: boolean;
  error: string | null;
  loading: boolean;
}

interface Loaded {
  key: string;
  data: WhatIfResponse | null;
  unsupported: boolean;
  error: string | null;
}

/**
 * One what-if run for a building. Runs again whenever the changes, the horizon
 * or `runId` change; the previous answer stays on screen while the next loads.
 * The request is a calculation only — it stores nothing anywhere.
 */
export function useWhatIf(buildingId: string | null | undefined, changes: WhatIfChanges, hours: number, runId = 0): WhatIfState {
  const [loaded, setLoaded] = useState<Loaded | null>(null);
  const body = buildingId ? JSON.stringify({ buildingId, changes, hours }) : null;
  const key = `${body}|${runId}`;

  useEffect(() => {
    if (!body) return;
    const controller = new AbortController();
    fetch('/api/whatif', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body, signal: controller.signal })
      .then(async (res) => {
        if (res.status === 404) return setLoaded({ key, data: null, unsupported: true, error: null });
        const json = (await res.json()) as WhatIfResponse & { error?: string };
        if (!res.ok) throw new Error(json.error ?? `HTTP ${res.status}`);
        setLoaded({ key, data: json, unsupported: false, error: null });
      })
      .catch((err: unknown) => {
        if (controller.signal.aborted) return;
        setLoaded((previous) => ({ key, data: previous?.data ?? null, unsupported: false, error: err instanceof Error ? err.message : 'Failed to run' }));
      });
    return () => controller.abort();
  }, [body, key]);

  return {
    data: loaded?.data ?? null,
    unsupported: loaded?.unsupported ?? false,
    error: loaded && loaded.key === key ? loaded.error : null,
    loading: !!body && loaded?.key !== key,
  };
}

export interface EquipmentGroup {
  systemType: string;
  nodes: EquipmentOption[];
}

/** The equipment of a building that can be taken out of service, grouped by system. */
export function useEquipment(buildingId: string | null | undefined): EquipmentGroup[] {
  const [loaded, setLoaded] = useState<{ id: string; groups: EquipmentGroup[] } | null>(null);
  useEffect(() => {
    if (!buildingId) return;
    let stale = false;
    fetch(`/api/whatif/dependencies?buildingId=${encodeURIComponent(buildingId)}`)
      .then((res) => (res.ok ? (res.json() as Promise<{ equipment: EquipmentGroup[] }>) : { equipment: [] }))
      .then((json) => {
        if (!stale) setLoaded({ id: buildingId, groups: json.equipment });
      })
      .catch(() => {
        if (!stale) setLoaded({ id: buildingId, groups: [] });
      });
    return () => {
      stale = true;
    };
  }, [buildingId]);
  return loaded && loaded.id === buildingId ? loaded.groups : [];
}

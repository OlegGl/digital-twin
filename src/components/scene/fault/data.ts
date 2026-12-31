'use client';

/**
 * What the fault focus panel shows and does not own: the incident with its
 * work order (team C) and a cost estimate (team D). One request to
 * `GET /api/fault-focus/context`, which asks those services on the server and
 * answers `null` for whatever is missing — so nothing here can fail loudly.
 */
import { useEffect, useState } from 'react';
import { parseCostEstimate, type FocusCost, type FocusIncident } from '@/lib/faultFocus';

export interface FocusContext {
  /** The incident in focus, or the open incident that names the alert in focus. */
  incident: FocusIncident | null;
  /** Whether the incidents service answered at all (false: not deployed, or not allowed). */
  incidentsAvailable: boolean;
  /** An estimate for the problem, when the reader may see money and one can be made. */
  cost: FocusCost | null;
  loading: boolean;
}

const NONE: FocusContext = { incident: null, incidentsAvailable: false, cost: null, loading: false };
const LOADING: FocusContext = { ...NONE, loading: true };

export interface FocusContextQuery {
  buildingId: string | null;
  alertId?: string | null;
  incidentId?: string | null;
  /** An early warning: the point it is on. */
  warningSensorId?: string | null;
}

export function useFocusContext(query: FocusContextQuery, refreshKey = ''): FocusContext {
  const { buildingId, alertId, incidentId, warningSensorId } = query;
  const key = buildingId && (alertId || incidentId || warningSensorId) ? `${buildingId}|${alertId ?? ''}|${incidentId ?? ''}|${warningSensorId ?? ''}` : '';
  const [loaded, setLoaded] = useState<{ key: string; value: FocusContext } | null>(null);

  useEffect(() => {
    if (!key || !buildingId) return;
    let stale = false;
    const params = new URLSearchParams({ buildingId });
    if (incidentId) params.set('incidentId', incidentId);
    else if (alertId) params.set('alertId', alertId);
    else if (warningSensorId) params.set('warningSensorId', warningSensorId);
    fetch(`/api/fault-focus/context?${params.toString()}`, { cache: 'no-store', credentials: 'same-origin' })
      .then((r) => (r.ok ? (r.json() as Promise<Partial<FocusContext>>) : null))
      .catch(() => null)
      .then((body) => {
        if (stale) return;
        if (!body) {
          // A failed refresh keeps the last good answer.
          setLoaded((prev) => (prev && prev.key === key ? prev : { key, value: NONE }));
          return;
        }
        setLoaded({
          key,
          value: {
            incident: body.incident && typeof body.incident === 'object' ? (body.incident as FocusIncident) : null,
            incidentsAvailable: body.incidentsAvailable === true,
            // Validated again here: only a well-formed range is ever shown as money.
            cost: body.cost ? (parseCostEstimate({ estimate: { ...body.cost, mark: body.cost.origin, markLabel: body.cost.originLabel } }) ?? null) : null,
            loading: false,
          },
        });
      });
    return () => {
      stale = true;
    };
  }, [key, buildingId, alertId, incidentId, warningSensorId, refreshKey]);

  if (!key) return NONE;
  return loaded && loaded.key === key ? loaded.value : LOADING;
}

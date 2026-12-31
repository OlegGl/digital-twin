import type { NextRequest } from 'next/server';
import { getSession, requirePermission, toErrorResponse, can } from '@/lib/platform/server';
import { parseCostEstimate, parseIncidentResponse, type FocusCost, type FocusIncident } from '@/lib/faultFocus';

/**
 * GET /api/fault-focus/context?buildingId=…&alertId=… | &incidentId=… | &warningSensorId=…
 *   → { incident, incidentsAvailable, cost }
 *
 * What the 3D fault view shows beside a problem and does not own: the incident
 * and its work order (team C, `/api/incidents`) and a cost estimate (team D,
 * `POST /api/costs/estimate`). This route asks those services on the reader's
 * behalf — with the reader's own cookies, so their permission and tenant
 * checks apply — and answers 200 with `null` for whatever is missing, not
 * deployed or not allowed. The browser therefore makes one request and never
 * sees a 404 for a service that is not there yet.
 *
 * Plain HTTP to our own origin, short time limit, nothing stored.
 */

const TIME_LIMIT_MS = 4_000;

export interface FocusContextResponse {
  incident: FocusIncident | null;
  /** Whether the incidents service answered at all. */
  incidentsAvailable: boolean;
  cost: FocusCost | null;
}

export async function GET(request: NextRequest) {
  try {
    const session = requirePermission(await getSession(request), 'view');
    const params = request.nextUrl.searchParams;
    const buildingId = params.get('buildingId');
    const alertId = params.get('alertId');
    const incidentId = params.get('incidentId');
    const warningSensorId = params.get('warningSensorId');
    if (!buildingId || (!alertId && !incidentId && !warningSensorId)) {
      return Response.json({ error: 'Missing required params: buildingId and one of alertId, incidentId, warningSensorId' }, { status: 400 });
    }

    const origin = request.nextUrl.origin;
    const cookie = request.headers.get('cookie') ?? '';
    const ask = async (path: string, init?: RequestInit): Promise<{ ok: boolean; json: unknown }> => {
      try {
        const res = await fetch(`${origin}${path}`, {
          ...init,
          headers: { ...(init?.headers ?? {}), cookie },
          cache: 'no-store',
          redirect: 'manual',
          signal: AbortSignal.timeout(TIME_LIMIT_MS),
        });
        if (!res.ok) return { ok: false, json: null };
        return { ok: true, json: (await res.json()) as unknown };
      } catch {
        return { ok: false, json: null };
      }
    };
    const b = `buildingId=${encodeURIComponent(buildingId)}`;

    let incident: FocusIncident | null = null;
    let incidentsAvailable = false;
    if (incidentId) {
      const res = await ask(`/api/incidents/${encodeURIComponent(incidentId)}?${b}`);
      incident = parseIncidentResponse(res.json);
      incidentsAvailable = res.ok;
    } else if (alertId) {
      // The open incident that names this alert, if there is one.
      const res = await ask(`/api/incidents?${b}&alertId=${encodeURIComponent(alertId)}`);
      incidentsAvailable = res.ok;
      const body = res.json;
      const list = Array.isArray(body) ? body : body && typeof body === 'object' && Array.isArray((body as { incidents?: unknown }).incidents) ? (body as { incidents: unknown[] }).incidents : [];
      incident = list.map(parseIncidentResponse).find((i) => !!i && i.alertIds.includes(alertId) && i.status !== 'closed') ?? null;
      // A list may be a summary; the detail carries the work order.
      if (incident && !incident.workOrder) {
        incident = parseIncidentResponse((await ask(`/api/incidents/${encodeURIComponent(incident.id)}?${b}`)).json) ?? incident;
      }
    }

    let cost: FocusCost | null = null;
    if (can(session.user.role, 'financials.view')) {
      // Team D's request kinds: an incident's member alerts together, one alert, or an early warning.
      const request =
        incident && incident.alertIds.length > 0
          ? { kind: 'incident', buildingId, alertIds: incident.alertIds, incidentId: incident.id }
          : alertId
            ? { kind: 'alert', buildingId, alertId }
            : warningSensorId
              ? { kind: 'prediction', buildingId, sensorId: warningSensorId }
              : null;
      if (request) {
        const res = await ask('/api/costs/estimate', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(request) });
        cost = parseCostEstimate(res.json);
      }
      // The figure stored on the incident, when the estimator did not answer.
      if (!cost && incident?.costEstimate) cost = { headline: 'Estimated cost', money: incident.costEstimate, perHour: null, origin: null, originLabel: null };
    } else if (incident) {
      // Money is not for this reader: it does not leave the server.
      incident = { ...incident, costEstimate: null };
    }

    const body: FocusContextResponse = { incident, incidentsAvailable, cost };
    return Response.json(body, { headers: { 'Cache-Control': 'no-store' } });
  } catch (err) {
    return toErrorResponse(err) ?? Response.json({ error: 'Failed to read the fault context' }, { status: 500 });
  }
}

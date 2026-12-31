'use client';

import { useState } from 'react';
import { useSearchParams } from 'next/navigation';
import { incidentHref, openIncidentFromWarning, useIncidents, useIsLarge } from '@/lib/incidents/client';
import type { IncidentView } from '@/lib/incidents/types';
import type { UseAlerts } from '@/lib/monitoring/client';
import type { PredictionsState } from '@/lib/predict/client';
import { useSession } from '@/lib/platform/client';
import { IncidentCard } from './IncidentBits';
import IncidentPane from './IncidentPane';

interface Props {
  buildingId: string | null;
  alerts: UseAlerts;
  now: number;
  /** Early warnings: a person may turn one into a proactive incident. */
  predictions?: PredictionsState;
  className?: string;
}

const isOpen = (i: IncidentView) => i.status !== 'resolved' && i.status !== 'closed';

/**
 * The incidents of the building on the alerts page: related alarms grouped
 * into one problem each, worst first. Alarms stay exactly as they are below.
 */
export default function IncidentsSection({ buildingId, alerts, now, predictions, className = '' }: Props) {
  const refreshKey = alerts.data?.generatedAt ?? '';
  const incidents = useIncidents(buildingId, refreshKey);
  const selectedId = useSearchParams().get('incident');
  const { can } = useSession();
  const large = useIsLarge();
  const [showDone, setShowDone] = useState(false);
  const [expanded, setExpanded] = useState(false);
  const [opening, setOpening] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const all = incidents.data?.incidents ?? [];
  const open = all.filter(isOpen);
  const done = all.filter((i) => !isOpen(i));
  const shown = showDone ? done : open;
  // The alarms below stay the main thing on this page: three incidents, the rest on request (the selected one always).
  const visible = expanded ? shown : shown.filter((i, n) => n < 3 || i.id === selectedId);

  const select = (i: IncidentView) => window.history.pushState(null, '', incidentHref(i.id));

  // Early warnings that are not already somebody's job.
  const covered = new Set(open.flatMap((i) => i.affectedSensorIds));
  const warnings = can('incidents.manage') && !incidents.data?.degraded ? (predictions?.data?.predictions ?? []).filter((p) => !covered.has(p.sensorId)) : [];
  const openFromWarning = async (sensorId: string) => {
    if (!buildingId) return;
    setOpening(sensorId);
    setError(null);
    try {
      const { incident } = await openIncidentFromWarning(buildingId, sensorId);
      await incidents.refresh();
      window.history.pushState(null, '', incidentHref(incident.id));
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not open the incident');
    } finally {
      setOpening(null);
    }
  };

  return (
    <section data-testid="incidents" data-count={open.length} aria-label="Incidents" className={className}>
      <div className="flex items-center gap-2">
        <h2 className="flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wider text-gray-500">
          Incidents
          {open.length > 0 && <span className="rounded-full bg-white/10 px-1.5 text-[11px] font-semibold tabular-nums normal-case text-gray-200">{open.length}</span>}
          <span className="font-normal normal-case tracking-normal text-gray-600">· related alarms as one problem</span>
        </h2>
        {done.length > 0 && (
          <button
            type="button"
            data-testid="incidents-toggle-done"
            aria-pressed={showDone}
            onClick={() => setShowDone((v) => !v)}
            className="ml-auto rounded px-2 py-1 text-[11px] font-medium text-blue-300 hover:bg-white/5 focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-400"
          >
            {showDone ? `Show open (${open.length})` : `Show resolved (${done.length})`}
          </button>
        )}
      </div>

      {incidents.data?.degraded && (
        <p data-testid="incidents-degraded" role="status" className="mt-2 rounded-md border border-orange-500/40 bg-orange-500/10 px-3 py-2 text-xs text-orange-100">
          {incidents.data.degraded}
        </p>
      )}
      {error && <p role="alert" className="mt-2 text-xs text-red-300">{error}</p>}

      {shown.length === 0 ? (
        <p data-testid="incidents-empty" className="mt-1 text-xs text-gray-500">
          {!incidents.data
            ? incidents.error
              ? 'Incidents are unavailable right now.'
              : 'Checking for open incidents…'
            : showDone
              ? 'No resolved incidents.'
              : 'No open incidents.'}
        </p>
      ) : (
        <div className="mt-2 space-y-2">
          {visible.map((i) => (
            <IncidentCard key={i.id} incident={i} now={now} selected={i.id === selectedId} onSelect={select} showMoney={can('financials.view')} />
          ))}
          {shown.length > visible.length || (expanded && shown.length > 3) ? (
            <button
              type="button"
              data-testid="incidents-show-all"
              aria-expanded={expanded}
              onClick={() => setExpanded((v) => !v)}
              className="w-full rounded-md border border-gray-800 px-3 py-2 text-xs font-medium text-blue-300 hover:bg-white/5 focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-400"
            >
              {expanded ? 'Show fewer' : `Show all ${shown.length} incidents`}
            </button>
          ) : null}
        </div>
      )}

      {warnings.length > 0 && !showDone && (
        <details data-testid="incidents-from-warnings" className="mt-2 rounded-md border border-gray-800 bg-[#111118] px-3 py-2 text-xs text-gray-400">
          <summary className="cursor-pointer select-none text-gray-300">Act before it alarms — open an incident from an early warning ({warnings.length})</summary>
          <ul className="mt-2 space-y-1.5">
            {warnings.slice(0, 6).map((p) => (
              <li key={p.sensorId} className="flex items-center gap-2">
                <span className="min-w-0 flex-1 truncate" title={p.summary}>{p.sensorName} — {p.floorName}</span>
                <button
                  type="button"
                  data-testid="incident-open-from-warning"
                  data-sensor-id={p.sensorId}
                  disabled={opening !== null}
                  onClick={() => void openFromWarning(p.sensorId)}
                  className="min-h-[32px] flex-none rounded border border-gray-600 px-2 text-[11px] font-medium text-gray-100 hover:bg-white/5 disabled:opacity-50 focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-400"
                >
                  {opening === p.sensorId ? 'Opening…' : 'Open incident'}
                </button>
              </li>
            ))}
          </ul>
        </details>
      )}

      {/* Small screens: the selected incident covers the list (the page's own detail column is hidden there). */}
      {large === false && selectedId && (
        <div className="fixed inset-x-0 bottom-0 top-14 z-40 overflow-y-auto bg-[#0a0a0f] p-4">
          <IncidentPane screen="narrow" buildingId={buildingId} alerts={alerts} now={now} onChanged={incidents.refresh} />
        </div>
      )}
    </section>
  );
}

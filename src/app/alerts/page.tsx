'use client';

import { Suspense, useEffect, useMemo, useRef, useState } from 'react';
import { useSearchParams } from 'next/navigation';
import { useSelectedBuildingId } from '@/lib/buildingStore';
import { useAlerts, useAlertsNow, useBuilding, useNow, useSimulation } from '@/lib/monitoring/client';
import { SilencedFaultRow, silencedFaults, silencedHeadline } from '@/components/monitoring/Silenced';
import type { Alert } from '@/lib/monitoring/types';
import AlertDetail from '@/components/monitoring/AlertDetail';
import EarlyWarnings from '@/components/predict/EarlyWarnings';
import IncidentsSection from '@/components/incidents/IncidentsSection';
import IncidentPane from '@/components/incidents/IncidentPane';
import { usePredictions } from '@/lib/predict/client';
import { OriginLegend, sensorOrigin } from '@/components/DataOrigin';
import { useRealWorld } from '@/lib/realworld/client';
import { AlertRow, MonitoringUnavailable, SeverityIcon } from '@/components/monitoring/AlertBits';
import OtherLocations from '@/components/portfolio/OtherLocations';
import SimulatorPanel from '@/components/monitoring/SimulatorPanel';
import { runningAt, simulationAt } from '@/lib/monitoring/scenarios';
import { useSession } from '@/lib/platform/client';
import { DegradedBanner } from '@/components/monitoring/HealthOverview';
import { SEVERITY_RANK, alertHref, formatClock, isActive } from '@/components/monitoring/format';

type Filter = 'open' | 'acknowledged' | 'resolved' | 'all';

const FILTERS: { id: Filter; label: string; match: (a: Alert) => boolean }[] = [
  { id: 'open', label: 'Open', match: (a) => a.workflow !== 'resolved' },
  { id: 'acknowledged', label: 'Acknowledged', match: (a) => a.workflow === 'acknowledged' },
  { id: 'resolved', label: 'Resolved', match: (a) => a.workflow === 'resolved' },
  { id: 'all', label: 'All', match: () => true },
];

const EMPTY_TEXT: Record<Filter, { title: string; body: string }> = {
  open: { title: 'All systems normal', body: 'No open alerts. Every monitored point is inside its limits.' },
  acknowledged: { title: 'Nothing acknowledged', body: 'No alerts are currently acknowledged and in progress.' },
  resolved: { title: 'No resolved alerts', body: 'Resolved alerts are kept here with their full timeline.' },
  all: { title: 'All systems normal', body: 'No alerts have been raised in the monitoring window.' },
};

function AlertsPageInner() {
  const searchParams = useSearchParams();
  const selectedAlertId = searchParams.get('alert');
  const [buildingId, setBuildingId] = useSelectedBuildingId();
  const building = useBuilding(buildingId);
  const alerts = useAlerts(buildingId);
  const realWorld = useRealWorld(buildingId);
  const sim = useSimulation();
  const clock = useNow();
  const now = useAlertsNow(alerts);
  const quietFaults = silencedFaults(alerts.data, alerts.open);
  // Advisory only: never part of the alert list, its tabs or its counts.
  const predictions = usePredictions(buildingId, alerts.data?.generatedAt ?? '');

  const [filter, setFilter] = useState<Filter>('open');
  const [simOpen, setSimOpen] = useState(false);
  // Starting and stopping test faults needs `simulator.run`; the server ignores anyone else's simulator cookie.
  const { can } = useSession();
  const canSimulate = can('simulator.run');

  // Escape closes the simulator (unless the operator is typing in a field).
  useEffect(() => {
    if (!simOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setSimOpen(false);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [simOpen]);

  // Open alerts first, worst first; the server's order (newest first) breaks ties.
  const all = useMemo(
    () =>
      [...(alerts.data?.alerts ?? [])]
        .map((a, i) => ({ a, i }))
        .sort(
          (x, y) =>
            Number(x.a.workflow === 'resolved') - Number(y.a.workflow === 'resolved') ||
            (x.a.workflow === 'resolved' ? 0 : SEVERITY_RANK[x.a.severity] - SEVERITY_RANK[y.a.severity]) ||
            x.i - y.i,
        )
        .map(({ a }) => a),
    [alerts.data],
  );
  const counts = useMemo(() => {
    const c = {} as Record<Filter, number>;
    for (const f of FILTERS) c[f.id] = all.filter(f.match).length;
    return c;
  }, [all]);
  const rows = useMemo(() => all.filter(FILTERS.find((f) => f.id === filter)!.match), [all, filter]);
  const selected = selectedAlertId ? all.find((a) => a.id === selectedAlertId) ?? null : null;

  // Opening a detail from the list adds one history entry; closing it goes back
  // to that list entry, so browser Back never lands on a duplicate of the list.
  const pushedDetail = useRef(false);
  useEffect(() => {
    const onPop = () => {
      pushedDetail.current = false;
    };
    window.addEventListener('popstate', onPop);
    return () => window.removeEventListener('popstate', onPop);
  }, []);

  const select = (a: Alert) => {
    // Native history keeps selection instant; Next syncs useSearchParams with it.
    if (selectedAlertId) window.history.replaceState(null, '', alertHref(a.id));
    else {
      window.history.pushState(null, '', alertHref(a.id));
      pushedDetail.current = true;
    }
  };
  const clearSelection = () => {
    if (pushedDetail.current) {
      pushedDetail.current = false;
      window.history.back();
    } else {
      // Arrived by deep link: there is no list entry to go back to.
      window.history.replaceState(null, '', '/alerts');
    }
  };

  const critical = alerts.open.filter((a) => a.severity === 'critical').length;
  const warning = alerts.open.filter((a) => a.severity === 'warning').length;
  const present = alerts.open.filter(isActive).length;
  const awaiting = alerts.open.length - present;
  const unack = alerts.open.filter((a) => a.workflow === 'new').length;
  const noData = !alerts.data;
  // Only this building's simulated faults: a fault running at another location does not touch these alerts.
  const simHere = runningAt(sim.state, buildingId);
  const simActive = Object.keys(simulationAt(sim.state, buildingId)).length > 0;

  return (
    <div data-testid="alerts-page" className="relative h-full overflow-y-auto">
      <div className="mx-auto max-w-[1500px] space-y-4 p-4 md:p-6">
        {/* Header */}
        <div className="flex flex-wrap items-center gap-x-6 gap-y-3">
          <div className={`min-w-0 ${selectedAlertId ? 'max-lg:hidden' : ''}`}>
            <h1 className="text-xl font-bold text-white">Alerts</h1>
            <p className="truncate text-sm text-gray-500">
              {building?.name ?? (buildingId || 'Loading building…')}
              {alerts.updatedAt ? ` · updated ${formatClock(alerts.updatedAt)}` : ''}
            </p>
            <OriginLegend className="mt-1" />
          </div>
          <dl className={`flex flex-wrap items-center gap-x-4 gap-y-1 text-sm ${selectedAlertId ? 'max-lg:hidden' : ''}`} aria-label="Open alert summary">
            <div className={`flex items-center gap-1.5 ${critical ? 'text-red-300' : 'text-gray-500'}`}>
              <SeverityIcon severity="critical" />
              <dd className="font-semibold tabular-nums">{noData ? '–' : critical}</dd>
              <dt className="text-xs">critical</dt>
            </div>
            <div className={`flex items-center gap-1.5 ${warning ? 'text-amber-300' : 'text-gray-500'}`}>
              <SeverityIcon severity="warning" />
              <dd className="font-semibold tabular-nums">{noData ? '–' : warning}</dd>
              <dt className="text-xs">warning</dt>
            </div>
            <div className={`flex items-center gap-1.5 ${unack ? 'text-blue-300' : 'text-gray-500'}`}>
              <dd className="font-semibold tabular-nums">{noData ? '–' : unack}</dd>
              <dt className="text-xs">unacknowledged</dt>
            </div>
            {!noData && alerts.open.length > 0 && (
              <div data-testid="alerts-condition-summary" className="basis-full text-xs text-gray-400 sm:basis-auto">
                <span className={present ? 'font-medium text-gray-100' : ''}>
                  {present} fault{present === 1 ? '' : 's'} present
                </span>
                {awaiting > 0 && <span className="text-sky-300"> · {awaiting} returned to normal, awaiting sign-off</span>}
              </div>
            )}
          </dl>
          {canSimulate && <button
            type="button"
            data-testid="simulator-toggle"
            aria-expanded={simOpen}
            aria-controls="simulator-panel"
            onClick={() => setSimOpen((v) => !v)}
            className={`ml-auto inline-flex min-h-[40px] items-center gap-2 rounded-md border border-dashed px-3 text-sm font-medium transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-violet-300 ${
              simOpen ? 'border-violet-400 bg-violet-500/15 text-violet-100' : 'border-violet-500/60 text-violet-200 hover:bg-violet-500/10'
            }`}
          >
            <svg className="h-4 w-4" fill="none" stroke="currentColor" strokeWidth={1.5} viewBox="0 0 24 24" aria-hidden="true">
              <path strokeLinecap="round" strokeLinejoin="round" d="M9.75 3.1v5.6a2.25 2.25 0 01-.66 1.6L5 14.5m4.75-11.4c-.25.02-.5.05-.75.08m.75-.08a24.3 24.3 0 014.5 0m0 0v5.6c0 .6.24 1.17.66 1.6L19 14.5m-4.25-11.4c.25.02.5.05.75.08M19 14.5l1.4 4.2a1.5 1.5 0 01-1.42 1.98H5.02a1.5 1.5 0 01-1.42-1.98L5 14.5m14 0H5" />
            </svg>
            Fault simulator
            <span className="rounded bg-violet-500/25 px-1 py-0.5 text-[9px] font-bold uppercase tracking-wider">Test data</span>
            {simHere > 0 && (
              <span className="rounded-full bg-violet-500 px-1.5 text-[11px] font-bold tabular-nums text-white" title="Simulated faults running at this building">
                {simHere}
              </span>
            )}
          </button>}
        </div>

        <OtherLocations className={selectedAlertId ? 'max-lg:hidden' : ''} />

        {simOpen && canSimulate && (
          <SimulatorPanel
            buildingId={buildingId}
            building={building}
            now={clock}
            onClose={() => setSimOpen(false)}
            onSwitchBuilding={(id) => setBuildingId(id)}
          />
        )}

        {simActive && !simOpen && (
          <p data-testid="simulation-active-note" className={`rounded-md border border-dashed border-violet-500/40 bg-violet-500/5 px-3 py-2 text-xs text-violet-200 ${selectedAlertId ? 'max-lg:hidden' : ''}`}>
            Synthetic fault simulation is in use
            {simHere > 0 ? ` — ${simHere} simulated fault${simHere === 1 ? '' : 's'} running` : ' — all simulated faults are repaired'}.
            Alerts on this page may come from test data.
          </p>
        )}

        {alerts.data?.degraded && <DegradedBanner reason={alerts.data.degraded} />}

        {alerts.error && (
          <MonitoringUnavailable error={alerts.error} onRetry={() => void alerts.refresh()} stale={alerts.stale} updatedAt={alerts.updatedAt} />
        )}

        <div className="grid grid-cols-1 gap-4 lg:grid-cols-[minmax(340px,440px)_minmax(0,1fr)] lg:items-start">
          {/* Master: list */}
          <div className={`lg:sticky lg:top-0 ${selectedAlertId ? 'max-lg:hidden' : ''}`}>
            <IncidentsSection buildingId={buildingId} alerts={alerts} now={now} predictions={predictions} className="mb-4" />
            <EarlyWarnings state={predictions} variant="compact" now={now} className="mb-4" />
            <div role="tablist" aria-label="Filter alerts" className="mb-3 flex gap-1 overflow-x-auto rounded-lg border border-gray-800 bg-[#111118] p-1 scrollbar-none">
              {FILTERS.map((f) => (
                <button
                  key={f.id}
                  type="button"
                  role="tab"
                  aria-selected={filter === f.id}
                  data-testid={`alerts-filter-${f.id}`}
                  onClick={() => setFilter(f.id)}
                  className={`flex min-h-[40px] flex-none items-center justify-center gap-1.5 whitespace-nowrap rounded-md px-3 text-sm sm:flex-1 font-medium transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-400 ${
                    filter === f.id ? 'bg-blue-600/25 text-blue-200' : 'text-gray-400 hover:bg-white/5 hover:text-gray-200'
                  }`}
                >
                  {f.label}
                  <span className={`min-w-[1.25rem] rounded-full px-1 text-center text-[11px] tabular-nums ${filter === f.id ? 'bg-blue-500/30' : 'bg-white/5 text-gray-500'}`}>
                    {noData ? '–' : counts[f.id]}
                  </span>
                </button>
              ))}
            </div>

            <div data-testid="alerts-list" aria-busy={alerts.loading} className="space-y-2 lg:max-h-[calc(100vh-56px-9rem)] lg:overflow-y-auto lg:pr-1">
              {noData ? (
                alerts.error ? (
                  <p className="rounded-lg border border-gray-800 bg-[#111118] p-6 text-center text-sm text-gray-400">
                    The alert list cannot be shown until monitoring data is available again.
                  </p>
                ) : (
                  <div data-testid="alerts-loading" className="space-y-2" aria-label="Loading alerts">
                    {[0, 1, 2].map((i) => (
                      <div key={i} className="h-24 rounded-lg border border-gray-800 bg-[#111118] animate-pulse" />
                    ))}
                  </div>
                )
              ) : rows.length === 0 ? (
                (filter === 'open' || filter === 'all') && quietFaults.length > 0 ? (
                  // Nothing is open, but a fault is live on a resolved alert: never an all-clear.
                  <div data-testid="alerts-empty" data-state="fault-present" className="rounded-lg border border-dashed border-amber-500/60 bg-amber-500/[0.06] p-4">
                    <div className="text-base font-semibold text-white">
                      No open alerts — {quietFaults.length} {quietFaults.length === 1 ? 'fault' : 'faults'} still present on{' '}
                      {quietFaults.length === 1 ? 'a resolved alert' : 'resolved alerts'}
                    </div>
                    <p className="mt-1 text-sm text-amber-100/90">
                      {silencedHeadline(quietFaults)}. Reopen the alert if the work is not finished.
                    </p>
                    <div className="mt-3 space-y-2">
                      {quietFaults.map((f) => (
                        <SilencedFaultRow key={f.sensorId} fault={f} onSelect={(x) => x.alert && select(x.alert)} />
                      ))}
                    </div>
                  </div>
                ) : (
                <div data-testid="alerts-empty" data-state="clear" className="rounded-lg border border-gray-800 bg-[#111118] px-6 py-10 text-center">
                  {(filter === 'open' || filter === 'all') && !alerts.error && (
                    <div className="mx-auto mb-3 flex h-11 w-11 items-center justify-center rounded-full bg-green-500/15 text-green-300">
                      <svg className="h-6 w-6" viewBox="0 0 12 12" fill="none" stroke="currentColor" strokeWidth={1.5} aria-hidden="true">
                        <path d="M2 6.5 4.8 9 10 3" strokeLinecap="round" strokeLinejoin="round" />
                      </svg>
                    </div>
                  )}
                  <div className="text-base font-semibold text-white">{EMPTY_TEXT[filter].title}</div>
                  <p className="mt-1 text-sm text-gray-400">{EMPTY_TEXT[filter].body}</p>
                  {filter === 'open' && alerts.data && (
                    <p className="mt-2 text-xs text-gray-500">
                      {alerts.data.summary.sensorsTotal - alerts.data.summary.sensorsOffline} of {alerts.data.summary.sensorsTotal} sensors reporting
                      {alerts.updatedAt ? ` · checked ${formatClock(alerts.updatedAt)}` : ''}
                    </p>
                  )}
                </div>
                )
              ) : (
                <>
                  {rows.map((a) => (
                    <AlertRow key={a.id} alert={a} now={now} selected={a.id === selectedAlertId} onSelect={select} />
                  ))}
                  {filter === 'open' &&
                    quietFaults.map((f) => (
                      <SilencedFaultRow key={f.sensorId} fault={f} onSelect={(x) => x.alert && select(x.alert)} />
                    ))}
                </>
              )}
            </div>
          </div>

          {/* Detail */}
          <div className={`min-w-0 ${selectedAlertId ? '' : 'max-lg:hidden'}`}>
            {!selectedAlertId && searchParams.get('incident') ? (
              <IncidentPane screen="wide" buildingId={buildingId} alerts={alerts} now={now} />
            ) : selected ? (
              <AlertDetail
                key={selected.id}
                alert={selected}
                building={building}
                sensorStatus={alerts.data?.sensorStatus ?? {}}
                now={now}
                refreshKey={alerts.data?.generatedAt ?? ''}
                onBack={clearSelection}
                origin={sensorOrigin(alerts.data, selected.sensorId)}
                realWorld={realWorld.data}
              />
            ) : selectedAlertId ? (
              <div data-testid="alert-detail-missing" className="rounded-lg border border-gray-800 bg-[#111118] p-8 text-center">
                {noData && !alerts.error ? (
                  <p className="text-sm text-gray-500 animate-pulse">Loading alert…</p>
                ) : (
                  <>
                    <div className="text-base font-semibold text-white">
                      {noData ? 'Alert cannot be loaded' : 'This alert is no longer listed'}
                    </div>
                    <p className="mx-auto mt-1 max-w-md text-sm text-gray-400">
                      {noData
                        ? 'Monitoring data is unavailable right now.'
                        : 'It may belong to another building, or its fault episode is no longer in the monitoring window.'}
                    </p>
                    <button
                      type="button"
                      onClick={clearSelection}
                      className="mt-4 inline-flex min-h-[40px] items-center rounded-md border border-gray-600 px-4 text-sm text-gray-100 hover:bg-white/5 focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-400"
                    >
                      Back to all alerts
                    </button>
                  </>
                )}
              </div>
            ) : (
              <div className="flex min-h-[320px] items-center justify-center rounded-lg border border-dashed border-gray-800 p-8 text-center">
                <div>
                  <div className="text-sm font-medium text-gray-300">
                    {alerts.open.length > 0
                      ? 'Select an alert'
                      : quietFaults.length > 0
                        ? 'A fault is still present on a resolved alert'
                        : 'Nothing needs attention'}
                  </div>
                  <p className="mt-1 max-w-sm text-sm text-gray-500">
                    {alerts.open.length === 0 && quietFaults.length > 0
                      ? 'Open it from the list to reopen it or follow its runbook. It is re-raised automatically if the fault persists.'
                      : alerts.open.length > 0
                      ? 'The chart, evidence, impact, runbook and timeline for the selected alert appear here.'
                      : 'When a fault is detected it appears in the list with its location, reading and limit.'}
                  </p>
                </div>
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}

export default function AlertsPage() {
  return (
    <Suspense
      fallback={
        <div className="flex h-full items-center justify-center">
          <div className="text-sm text-gray-500 animate-pulse">Loading alerts…</div>
        </div>
      }
    >
      <AlertsPageInner />
    </Suspense>
  );
}

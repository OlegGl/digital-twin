'use client';

import Link from 'next/link';
import type { BuildingConfig } from '@/lib/buildingSchema';
import { useNow, useSimulation, type UseAlerts } from '@/lib/monitoring/client';
import type { Severity } from '@/lib/monitoring/types';
import { AlertRow, MonitoringUnavailable, SeverityIcon } from './AlertBits';
import { SIM_BUILDING_ID } from './SimulatorPanel';
import { SEVERITY_RANK, formatClock } from './format';

type StructureStatus = 'ok' | 'warning' | 'critical' | 'unknown';

const STRUCTURE_STYLE: Record<StructureStatus, { cls: string; label: string }> = {
  ok: { cls: 'border-gray-800 bg-[#111118] text-gray-300', label: 'Normal' },
  warning: { cls: 'border-amber-500/60 bg-amber-500/10 text-amber-100', label: 'Warning' },
  critical: { cls: 'border-red-500/70 bg-red-500/10 text-red-100', label: 'Critical' },
  unknown: { cls: 'border-gray-800 bg-[#111118] text-gray-500', label: 'Unknown' },
};

function StatusGlyph({ status }: { status: StructureStatus }) {
  if (status === 'critical') return <SeverityIcon severity="critical" className="h-4 w-4 text-red-300" />;
  if (status === 'warning') return <SeverityIcon severity="warning" className="h-4 w-4 text-amber-300" />;
  if (status === 'unknown') return <span className="inline-block w-4 text-center text-gray-500" aria-hidden="true">?</span>;
  return (
    <svg className="h-4 w-4 text-green-400" viewBox="0 0 12 12" fill="none" stroke="currentColor" strokeWidth={2} aria-hidden="true">
      <path d="M2 6.5 4.8 9 10 3" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

function Stat({
  label,
  value,
  testId,
  tone,
  icon,
}: {
  label: string;
  value: string | number;
  testId: string;
  tone: string;
  icon?: React.ReactNode;
}) {
  return (
    <div className="min-w-0">
      <div className="flex items-center gap-1.5 text-xs text-gray-500">
        {icon}
        {label}
      </div>
      <div data-testid={testId} className={`mt-0.5 whitespace-nowrap text-2xl font-bold leading-none tabular-nums sm:text-3xl ${tone}`}>
        {value}
      </div>
    </div>
  );
}

/**
 * The first thing on the dashboard: is anything wrong right now, where, and how bad?
 */
export default function HealthOverview({ building, alerts }: { building: BuildingConfig; alerts: UseAlerts }) {
  const now = useNow();
  const sim = useSimulation();
  const data = alerts.data;
  const unknown = !data;

  const critical = alerts.open.filter((a) => a.severity === 'critical').length;
  const warning = alerts.open.filter((a) => a.severity === 'warning').length;
  const unack = alerts.open.filter((a) => a.workflow === 'new').length;
  const total = data?.summary.sensorsTotal ?? 0;
  const online = total - (data?.summary.sensorsOffline ?? 0);

  const overall: StructureStatus = unknown ? 'unknown' : critical ? 'critical' : warning ? 'warning' : 'ok';
  const headline =
    overall === 'unknown'
      ? alerts.error
        ? 'Status unknown'
        : 'Checking systems…'
      : overall === 'critical'
        ? `${critical} critical ${critical === 1 ? 'alert needs' : 'alerts need'} action now`
        : overall === 'warning'
          ? `${warning} ${warning === 1 ? 'warning' : 'warnings'} to act on this shift`
          : alerts.open.length > 0
            ? `${alerts.open.length} open ${alerts.open.length === 1 ? 'alert' : 'alerts'} to review`
            : 'All systems normal';

  const structures = building.structures ?? [];
  const structureStatus = (id: string): StructureStatus => {
    if (!data) return 'unknown';
    const sev: Severity | undefined = data.structureStatus[id];
    return sev === 'critical' ? 'critical' : sev === 'warning' ? 'warning' : 'ok';
  };
  const openByStructure = (id: string) => alerts.open.filter((a) => a.structureId === id).length;
  const sorted = [...alerts.open].sort((a, b) => SEVERITY_RANK[a.severity] - SEVERITY_RANK[b.severity]);
  const simActive = building.id === SIM_BUILDING_ID && Object.keys(sim.state).length > 0;

  return (
    <div className="mb-6 space-y-3">
      {alerts.error && (
        <MonitoringUnavailable error={alerts.error} onRetry={() => void alerts.refresh()} stale={alerts.stale} updatedAt={alerts.updatedAt} />
      )}

      <section
        data-testid="dashboard-health"
        data-status={overall}
        aria-label="Building health"
        className={`rounded-lg border p-4 md:p-5 ${
          overall === 'critical'
            ? 'border-red-500/60 bg-red-500/[0.06]'
            : overall === 'warning'
              ? 'border-amber-500/50 bg-amber-500/[0.05]'
              : 'border-gray-800 bg-[#111118]'
        }`}
      >
        <div className="flex flex-col gap-4 lg:flex-row lg:items-center lg:justify-between">
          <div className="flex min-w-0 items-center gap-3">
            <span
              className={`flex h-11 w-11 flex-shrink-0 items-center justify-center rounded-full ${
                overall === 'critical'
                  ? 'bg-red-500/20'
                  : overall === 'warning'
                    ? 'bg-amber-500/20'
                    : overall === 'ok'
                      ? 'bg-green-500/15'
                      : 'bg-white/5'
              }`}
            >
              <span className="scale-150">
                <StatusGlyph status={overall} />
              </span>
            </span>
            <div className="min-w-0">
              <div className="text-lg font-semibold leading-tight text-white" aria-live="polite">
                {headline}
              </div>
              <div className="mt-0.5 text-xs text-gray-500">
                {alerts.updatedAt ? `Last updated ${formatClock(alerts.updatedAt)} · refreshes every 10 s` : alerts.error ? 'No monitoring data received' : 'Waiting for the first reading…'}
                {!unknown && unack > 0 ? ` · ${unack} unacknowledged` : ''}
              </div>
            </div>
          </div>

          <div className="grid grid-cols-[auto_auto_1fr] gap-5 sm:gap-8">
            <Stat
              label="Critical"
              testId="health-critical-count"
              value={unknown ? '–' : critical}
              tone={critical ? 'text-red-300' : 'text-gray-200'}
              icon={<SeverityIcon severity="critical" className="h-3.5 w-3.5" />}
            />
            <Stat
              label="Warning"
              testId="health-warning-count"
              value={unknown ? '–' : warning}
              tone={warning ? 'text-amber-300' : 'text-gray-200'}
              icon={<SeverityIcon severity="warning" className="h-3.5 w-3.5" />}
            />
            <Stat
              label="Sensors online"
              testId="health-sensors-online"
              value={unknown ? '– / –' : `${online} / ${total}`}
              tone={!unknown && online < total ? 'text-amber-300' : 'text-gray-200'}
            />
          </div>
        </div>

        {simActive && (
          <p className="mt-3 rounded border border-dashed border-fuchsia-500/40 bg-fuchsia-500/5 px-2.5 py-1.5 text-[11px] text-fuchsia-200">
            Synthetic fault simulation is in use for this building — figures may include test data.
          </p>
        )}
      </section>

      {structures.length > 0 && (
        <ul aria-label="Health by structure" className="grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-6">
          {structures.map((s) => {
            const status = structureStatus(s.id);
            const style = STRUCTURE_STYLE[status];
            const n = openByStructure(s.id);
            return (
              <li
                key={s.id}
                data-testid={`structure-health-${s.id}`}
                data-status={status}
                className={`rounded-lg border px-3 py-2 ${style.cls}`}
              >
                <div className="flex items-center gap-1.5">
                  <StatusGlyph status={status} />
                  <span className="truncate text-sm font-medium text-white" title={s.name}>{s.name}</span>
                </div>
                <div className="mt-0.5 text-[11px]">
                  {style.label}
                  {n > 0 ? ` · ${n} open ${n === 1 ? 'alert' : 'alerts'}` : ''}
                </div>
              </li>
            );
          })}
        </ul>
      )}

      <section className="rounded-lg border border-gray-800 bg-[#111118] p-3 sm:p-4" aria-label="Active alerts">
        <div className="mb-3 flex items-center justify-between gap-3">
          <h2 className="text-sm font-semibold text-white">
            Active alerts
            {!unknown && <span className="ml-2 text-xs font-normal text-gray-500">{alerts.open.length} open</span>}
          </h2>
          <Link href="/alerts" className="rounded text-xs text-blue-400 hover:text-blue-300 focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-400">
            All alerts and history →
          </Link>
        </div>
        <div data-testid="dashboard-active-alerts" className="grid grid-cols-1 gap-2 xl:grid-cols-2">
          {unknown ? (
            <p className="py-4 text-center text-sm text-gray-500 xl:col-span-2">
              {alerts.error ? 'Alerts cannot be shown — monitoring data is unavailable.' : 'Loading alerts…'}
            </p>
          ) : sorted.length === 0 ? (
            <p data-testid="dashboard-all-clear" className="flex items-center justify-center gap-2 py-4 text-sm text-gray-300 xl:col-span-2">
              <StatusGlyph status="ok" />
              No open alerts — every monitored point is inside its limits.
            </p>
          ) : (
            sorted.map((a) => <AlertRow key={a.id} alert={a} now={now} compact />)
          )}
        </div>
      </section>
    </div>
  );
}

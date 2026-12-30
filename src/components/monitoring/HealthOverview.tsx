'use client';

import Link from 'next/link';
import type { ReactNode } from 'react';
import type { BuildingConfig } from '@/lib/buildingSchema';
import { useAlertsNow, useSimulation, type UseAlerts } from '@/lib/monitoring/client';
import { SilencedFaultRow, silencedFaults, silencedHeadline } from './Silenced';
import type { Alert, Severity } from '@/lib/monitoring/types';
import { AlertRow, MonitoringUnavailable, SeverityIcon } from './AlertBits';
import { SIM_BUILDING_ID } from './SimulatorPanel';
import { SEVERITY_RANK, formatClock, isActive } from './format';
import { SensorsOrigin } from '@/components/DataOrigin';

export type GroupStatus = 'ok' | 'warning' | 'critical' | 'unknown';

export interface GroupState {
  /** Worst open severity (what `data-status` reports). */
  status: GroupStatus;
  open: number;
  /** Open alerts whose fault is still present — these need action now. */
  active: number;
  /** Open alerts that returned to normal and only await an operator's resolve. */
  awaiting: number;
  /** Open alerts exist but every fault has returned to normal. */
  calm: boolean;
  /** Points still in alarm whose alert was resolved (it will be re-raised if the fault persists). */
  silenced: number;
  label: string;
}

/** Sensors that are in alarm although no open alert covers them (resolved while the fault is present). */
export function silencedSensorIds(sensorStatus: Record<string, unknown> | undefined, open: Alert[]): string[] {
  if (!sensorStatus) return [];
  const covered = new Set(open.filter((a) => a.condition === 'active').map((a) => a.sensorId));
  return Object.keys(sensorStatus).filter((id) => !covered.has(id));
}

/**
 * One convention for every tile that summarises a group of points (a structure,
 * a system): severity comes from the worst open alert; when every open alert in
 * the group has returned to normal the tile is calm and says so.
 */
export function groupState(open: Alert[], known: boolean, worst?: Severity, silenced = 0): GroupState {
  if (!known) return { status: 'unknown', open: 0, active: 0, awaiting: 0, calm: false, silenced: 0, label: 'Status unknown' };
  const active = open.filter(isActive).length;
  const awaiting = open.length - active;
  const sev =
    worst ?? [...open].sort((a, b) => SEVERITY_RANK[a.severity] - SEVERITY_RANK[b.severity])[0]?.severity;
  const status: GroupStatus = sev === 'critical' ? 'critical' : sev === 'warning' ? 'warning' : 'ok';
  const calm = open.length > 0 && active === 0;
  const quiet = silenced ? `${silenced} fault present, alert resolved — re-raises` : '';
  const label =
    open.length === 0
      ? quiet || 'Normal'
      : (calm ? 'Returned to normal · awaiting resolve' : `${active} active${awaiting ? ` · ${awaiting} awaiting resolve` : ''}`) +
        (quiet ? ` · ${quiet}` : '');
  return { status, open: open.length, active, awaiting, calm, silenced, label };
}

/** Border / background for a group tile. Calm tiles keep the severity icon but drop the alarm colours. */
export function groupTileClass(g: GroupState): string {
  if (g.status === 'unknown') return 'border-gray-800 bg-[#111118] text-gray-500';
  if (g.open === 0 && g.silenced > 0) return 'border-dashed border-amber-500/60 bg-amber-500/[0.06] text-amber-100';
  if (g.calm) return 'border-sky-500/40 bg-sky-500/[0.06] text-sky-100';
  if (g.status === 'critical') return 'border-red-500/70 bg-red-500/10 text-red-100';
  if (g.status === 'warning') return 'border-amber-500/60 bg-amber-500/10 text-amber-100';
  return 'border-gray-800 bg-[#111118] text-gray-300';
}

export function GroupGlyph({ state, className = 'h-4 w-4' }: { state: GroupState; className?: string }) {
  if (state.status === 'unknown') return <span className="inline-block w-4 text-center text-gray-500" aria-hidden="true">?</span>;
  if (state.open === 0 && state.silenced > 0) return <SeverityIcon severity="warning" className={`${className} text-amber-300`} />;
  if (state.calm) {
    // Returned to normal, not yet signed off: a clock-like "pending" ring with a tick.
    return (
      <svg className={`${className} text-sky-300`} viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth={1.8} aria-hidden="true">
        <circle cx="10" cy="10" r="7.5" strokeDasharray="3 2.2" />
        <path d="M6.5 10.3 9 12.6l4.6-5" strokeLinecap="round" strokeLinejoin="round" />
      </svg>
    );
  }
  if (state.status === 'critical') return <SeverityIcon severity="critical" className={`${className} text-red-300`} />;
  if (state.status === 'warning') return <SeverityIcon severity="warning" className={`${className} text-amber-300`} />;
  return (
    <svg className={`${className} text-green-400`} viewBox="0 0 12 12" fill="none" stroke="currentColor" strokeWidth={2} aria-hidden="true">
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
  sub,
}: {
  label: string;
  value: string | number;
  testId: string;
  tone: string;
  icon?: ReactNode;
  sub?: string;
}) {
  return (
    <div className="min-w-0">
      <div className="flex items-center gap-1.5 text-xs text-gray-500">
        {icon}
        {label}
      </div>
      <div data-testid={testId} className={`mt-0.5 whitespace-nowrap text-xl font-bold leading-none tabular-nums sm:text-3xl ${tone}`}>
        {value}
      </div>
      <div className="mt-1 min-h-[1rem] text-[11px] leading-tight text-gray-400">{sub}</div>
    </div>
  );
}

const plural = (n: number, one: string, many: string) => (n === 1 ? one : many);

/**
 * The first thing on the dashboard: is anything wrong right now, where, and how bad?
 * "Act now" (fault present) is kept apart from "sign off" (returned to normal).
 */
export default function HealthOverview({ building, alerts }: { building: BuildingConfig; alerts: UseAlerts }) {
  const now = useAlertsNow(alerts);
  const sim = useSimulation();
  const data = alerts.data;
  const unknown = !data;

  const open = alerts.open;
  const bySeverity = (sev: Severity) => open.filter((a) => a.severity === sev);
  const critical = bySeverity('critical');
  const warning = bySeverity('warning');
  const activeCritical = critical.filter(isActive).length;
  const activeWarning = warning.filter(isActive).length;
  const awaiting = open.filter((a) => !isActive(a)).length;
  const unack = open.filter((a) => a.workflow === 'new').length;
  const quietFaults = silencedFaults(data, open);
  const silenced = quietFaults.map((f) => f.sensorId);
  const structureOfSensor = new Map<string, string>();
  for (const f of building.floors) {
    if (f.structureId) for (const sn of f.sensors) structureOfSensor.set(sn.id, f.structureId);
  }
  const total = data?.summary.sensorsTotal ?? 0;
  const online = total - (data?.summary.sensorsOffline ?? 0);

  type Tone = 'unknown' | 'critical' | 'warning' | 'silenced' | 'awaiting' | 'ok';
  const tone: Tone = unknown
    ? 'unknown'
    : activeCritical
      ? 'critical'
      : activeWarning
        ? 'warning'
        : silenced.length > 0
          ? 'silenced'
          : open.length > 0
            ? 'awaiting'
            : 'ok';
  const headline =
    tone === 'unknown'
      ? alerts.error
        ? 'Status unknown'
        : 'Checking systems…'
      : tone === 'critical'
        ? `${activeCritical} critical ${plural(activeCritical, 'alert needs', 'alerts need')} action now`
        : tone === 'warning'
          ? `${activeWarning} ${plural(activeWarning, 'warning', 'warnings')} to act on this shift`
          : tone === 'silenced'
            ? silencedHeadline(quietFaults)
          : tone === 'awaiting'
            ? `No active faults — ${awaiting} returned to normal, awaiting sign-off`
            : 'All systems normal';
  const detail: string[] = [];
  if (tone === 'critical' && activeWarning) detail.push(`${activeWarning} active ${plural(activeWarning, 'warning', 'warnings')}`);
  if ((tone === 'critical' || tone === 'warning') && awaiting) detail.push(`${awaiting} returned to normal, awaiting sign-off`);
  if (!unknown && unack > 0) detail.push(`${unack} unacknowledged`);
  if (tone === 'silenced' && awaiting) detail.push(`${awaiting} returned to normal, awaiting sign-off`);
  if (silenced.length > 0 && tone !== 'silenced') {
    detail.push(
      `${silenced.length} ${plural(silenced.length, 'fault is', 'faults are')} still present on resolved ${plural(silenced.length, 'alert', 'alerts')} — will be re-raised`,
    );
  }

  // data-status keeps its meaning: the worst open severity.
  const overall: GroupStatus = unknown ? 'unknown' : critical.length ? 'critical' : warning.length ? 'warning' : 'ok';
  const split = (list: Alert[], activeCount: number) =>
    list.length === 0
      ? undefined
      : activeCount === list.length
        ? 'fault present'
        : activeCount === 0
          ? 'returned to normal'
          : `${activeCount} present · ${list.length - activeCount} cleared`;

  const structures = building.structures ?? [];
  const sorted = [...open].sort(
    (a, b) => Number(!isActive(a)) - Number(!isActive(b)) || SEVERITY_RANK[a.severity] - SEVERITY_RANK[b.severity],
  );
  const simActive = building.id === SIM_BUILDING_ID && Object.keys(sim.state).length > 0;

  const panelCls: Record<Tone, string> = {
    critical: 'border-red-500/60 bg-red-500/[0.06]',
    warning: 'border-amber-500/50 bg-amber-500/[0.05]',
    silenced: 'border-dashed border-amber-500/60 bg-amber-500/[0.06]',
    awaiting: 'border-sky-500/40 bg-sky-500/[0.05]',
    ok: 'border-gray-800 bg-[#111118]',
    unknown: 'border-gray-800 bg-[#111118]',
  };
  const glyphState: GroupState = {
    status: tone === 'critical' ? 'critical' : tone === 'warning' || tone === 'silenced' ? 'warning' : tone === 'unknown' ? 'unknown' : 'ok',
    open: open.length,
    active: activeCritical + activeWarning,
    awaiting,
    calm: tone === 'awaiting',
    silenced: silenced.length,
    label: '',
  };

  return (
    <div className="mb-6 space-y-3">
      {alerts.error && (
        <MonitoringUnavailable error={alerts.error} onRetry={() => void alerts.refresh()} stale={alerts.stale} updatedAt={alerts.updatedAt} />
      )}
      {data?.degraded && <DegradedBanner reason={data.degraded} />}

      <section
        data-testid="dashboard-health"
        data-status={overall}
        data-tone={tone}
        aria-label="Building health"
        className={`rounded-lg border p-4 md:p-5 ${panelCls[tone]}`}
      >
        <div className="flex flex-col gap-4 lg:flex-row lg:items-center lg:justify-between">
          <div className="flex min-w-0 items-center gap-3">
            <span
              className={`flex h-11 w-11 flex-shrink-0 items-center justify-center rounded-full ${
                tone === 'critical'
                  ? 'bg-red-500/20'
                  : tone === 'warning' || tone === 'silenced'
                    ? 'bg-amber-500/20'
                    : tone === 'awaiting'
                      ? 'bg-sky-500/15'
                      : tone === 'ok'
                        ? 'bg-green-500/15'
                        : 'bg-white/5'
              }`}
            >
              <GroupGlyph state={glyphState} className="h-6 w-6" />
            </span>
            <div className="min-w-0">
              <div className="text-lg font-semibold leading-tight text-white" aria-live="polite">
                {headline}
              </div>
              {detail.length > 0 && <div className="mt-0.5 text-sm text-gray-300">{detail.join(' · ')}</div>}
              <div className="mt-0.5 text-xs text-gray-500">
                {alerts.updatedAt
                  ? `Last updated ${formatClock(alerts.updatedAt)} · refreshes every 10 s`
                  : alerts.error
                    ? 'No monitoring data received'
                    : 'Waiting for the first reading…'}
              </div>
            </div>
          </div>

          <div className="grid grid-cols-[auto_auto_auto] justify-between gap-4 sm:justify-start sm:gap-8">
            <Stat
              label="Critical open"
              testId="health-critical-count"
              value={unknown ? '–' : critical.length}
              tone={activeCritical ? 'text-red-300' : 'text-gray-200'}
              icon={<SeverityIcon severity="critical" className="h-3.5 w-3.5" />}
              sub={unknown ? undefined : split(critical, activeCritical)}
            />
            <Stat
              label="Warning open"
              testId="health-warning-count"
              value={unknown ? '–' : warning.length}
              tone={activeWarning ? 'text-amber-300' : 'text-gray-200'}
              icon={<SeverityIcon severity="warning" className="h-3.5 w-3.5" />}
              sub={unknown ? undefined : split(warning, activeWarning)}
            />
            <Stat
              label="Sensors online"
              testId="health-sensors-online"
              value={unknown ? '– / –' : `${online} / ${total}`}
              tone={!unknown && online < total ? 'text-amber-300' : 'text-gray-200'}
              sub={!unknown && online < total ? `${total - online} not reporting` : undefined}
            />
          </div>
        </div>

        {simActive && (
          <p className="mt-3 rounded border border-dashed border-violet-500/40 bg-violet-500/5 px-2.5 py-1.5 text-[11px] text-violet-200">
            Synthetic fault simulation is in use for this building — figures may include test data.
          </p>
        )}
      </section>

      <section className="rounded-lg border border-gray-800 bg-[#111118] p-3 sm:p-4" aria-label="Active alerts">
        <div className="mb-3 flex items-center justify-between gap-3">
          <h2 className="text-sm font-semibold text-white">
            <SensorsOrigin data={alerts.data} sensorIds={open.map((a) => a.sensorId)} className="mr-1.5" />
            Open alerts
            {!unknown && open.length > 0 && (
              <span className="ml-2 text-xs font-normal text-gray-500">
                {activeCritical + activeWarning} fault{activeCritical + activeWarning === 1 ? '' : 's'} present
                {awaiting ? ` · ${awaiting} awaiting sign-off` : ''}
              </span>
            )}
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
          ) : sorted.length === 0 && quietFaults.length > 0 ? null : sorted.length === 0 ? (
            <p data-testid="dashboard-all-clear" className="flex items-center justify-center gap-2 py-3 text-sm text-gray-300 xl:col-span-2">
              <svg className="h-4 w-4 text-green-400" viewBox="0 0 12 12" fill="none" stroke="currentColor" strokeWidth={2} aria-hidden="true">
                <path d="M2 6.5 4.8 9 10 3" strokeLinecap="round" strokeLinejoin="round" />
              </svg>
              No open alerts — every monitored point is inside its limits.
            </p>
          ) : (
            sorted.map((a) => <AlertRow key={a.id} alert={a} now={now} compact />)
          )}
          {quietFaults.map((f) => (
            <SilencedFaultRow key={f.sensorId} fault={f} />
          ))}
        </div>
      </section>

      {structures.length > 0 && (
        <ul aria-label="Health by structure" className="grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-6">
          {structures.map((s) => {
            const mine = open.filter((a) => a.structureId === s.id);
            const g = groupState(
              mine,
              !!data,
              data?.structureStatus[s.id],
              silenced.filter((id) => structureOfSensor.get(id) === s.id).length,
            );
            return (
              <li
                key={s.id}
                data-testid={`structure-health-${s.id}`}
                data-status={g.status}
                data-condition={g.status === 'unknown' ? 'unknown' : g.open === 0 ? 'normal' : g.calm ? 'cleared' : 'active'}
                className={`rounded-lg border px-3 py-2 ${groupTileClass(g)}`}
              >
                <div className="flex items-start gap-1.5">
                  <span className="mt-0.5 flex-shrink-0">
                    <GroupGlyph state={g} />
                  </span>
                  <span className="text-sm font-medium leading-snug text-white">{s.name}</span>
                </div>
                <div className="mt-0.5 text-[11px] leading-snug">{g.label}</div>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}

/** The alert registry / operator history could not be read: live detection only. */
export function DegradedBanner({ reason }: { reason: string }) {
  return (
    <div
      data-testid="monitoring-degraded"
      role="status"
      title={reason}
      className="flex items-start gap-2 rounded-lg border border-amber-500/50 bg-amber-500/10 px-4 py-2.5 text-sm text-amber-100"
    >
      <svg className="mt-0.5 h-4 w-4 flex-shrink-0 text-amber-300" viewBox="0 0 20 20" fill="currentColor" aria-hidden="true">
        <path d="M10 1.8 19 17.5H1L10 1.8zM9 7.5v5h2v-5H9zm0 6.3v2h2v-2H9z" />
      </svg>
      <span>
        <strong className="font-semibold">Operator history unavailable — showing live detection only.</strong>{' '}
        <span className="text-amber-200/80">
          Acknowledgements, notes and resolved alerts are not shown and actions may not be saved.
        </span>
      </span>
    </div>
  );
}

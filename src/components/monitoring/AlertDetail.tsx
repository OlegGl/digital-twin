'use client';

import Link from 'next/link';
import FaultFocusLink from '@/components/scene/fault/FaultFocusLink';
import { useMemo, useState, type ReactNode } from 'react';
import type { BuildingConfig } from '@/lib/buildingSchema';
import { SensorFreshness } from '@/components/Freshness';
import {
  postAlertAction,
  useOperatorName,
  useStoredString,
} from '@/lib/monitoring/client';
import type { Alert, AlertActionType } from '@/lib/monitoring/types';
import { SENSOR_LABELS } from '@/types';
import AlertChart from './AlertChart';
import AlertCost from '@/components/costing/AlertCost';
import { OriginIcon, type DataOrigin } from '@/components/DataOrigin';
import { SystemRealContext } from '@/components/realworld/RealWorld';
import type { RealWorldResponse } from '@/lib/realworld/types';
import { SeverityBadge, WorkflowChip } from './AlertBits';
import {
  STATUS_HEX,
  alertLocation,
  formatAgo,
  formatDateTime,
  formatClock,
  formatDuration,
  formatUntil,
  formatValue,
  sensorHref,
  statusLabel,
  type LiveStatus,
} from './format';

interface Props {
  alert: Alert;
  building: BuildingConfig | null;
  sensorStatus: Record<string, 'warning' | 'alert'>;
  now: number;
  /** Changes with every alerts poll. */
  refreshKey: string;
  onBack?: () => void;
  /** Whether the alert's readings are real or generated test data. */
  origin?: DataOrigin;
  /** Real public data about the site, when it has loaded. */
  realWorld?: RealWorldResponse | null;
}

function Section({ title, children, aside, id }: { title: string; children: ReactNode; aside?: ReactNode; id?: string }) {
  return (
    <section id={id} className="scroll-mt-4 rounded-lg border border-gray-800 bg-[#111118] p-4">
      <div className="mb-3 flex items-center justify-between gap-3">
        <h3 className="text-xs font-semibold uppercase tracking-wider text-gray-400">{title}</h3>
        {aside}
      </div>
      {children}
    </section>
  );
}

const inputCls =
  'w-full rounded-md border border-gray-700 bg-[#0a0a14] px-3 py-2 text-sm text-gray-100 placeholder:text-gray-600 focus:border-blue-500 focus:outline-none focus:ring-1 focus:ring-blue-500';
const btnBase =
  'inline-flex min-h-[40px] items-center justify-center gap-2 rounded-md px-4 text-sm font-medium transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-400 disabled:cursor-not-allowed disabled:opacity-50';

// ─── Runbook (tick state per alert, kept in localStorage) ────────────────────

function Runbook({ alert }: { alert: Alert }) {
  const [raw, setRaw] = useStoredString(`dt-runbook:${alert.id}`);
  const done = useMemo(() => {
    try {
      const parsed: unknown = raw ? JSON.parse(raw) : [];
      return new Set(Array.isArray(parsed) ? (parsed as string[]) : []);
    } catch {
      return new Set<string>();
    }
  }, [raw]);

  const toggle = (id: string) => {
    const next = new Set(done);
    if (next.has(id)) next.delete(id);
    else next.add(id);
    setRaw(JSON.stringify([...next]));
  };
  const doneCount = alert.runbook.filter((s) => done.has(s.id)).length;

  return (
    <Section
      id="alert-runbook-section"
      title="First-response runbook"
      aside={
        <span className="text-xs tabular-nums text-gray-500">
          {doneCount} / {alert.runbook.length} done
        </span>
      }
    >
      <ol data-testid="alert-runbook" className="space-y-1.5">
        {alert.runbook.map((step, i) => {
          const checked = done.has(step.id);
          return (
            <li key={step.id}>
              <label
                data-testid="runbook-step"
                data-step-id={step.id}
                data-checked={checked ? 'true' : 'false'}
                className={`flex cursor-pointer items-start gap-3 rounded-md border px-3 py-2.5 transition-colors focus-within:ring-2 focus-within:ring-blue-400 ${
                  checked ? 'border-green-500/30 bg-green-500/5' : 'border-gray-800 bg-[#0d0d14] hover:border-gray-600'
                }`}
              >
                <input
                  type="checkbox"
                  checked={checked}
                  onChange={() => toggle(step.id)}
                  className="mt-0.5 h-4 w-4 flex-shrink-0 accent-green-500"
                />
                <span className="w-5 flex-shrink-0 text-xs font-semibold tabular-nums text-gray-500">{i + 1}.</span>
                <span className={`text-sm leading-snug ${checked ? 'text-gray-500 line-through' : 'text-gray-100'}`}>
                  {step.text}
                </span>
              </label>
            </li>
          );
        })}
      </ol>
    </Section>
  );
}

// ─── Timeline ────────────────────────────────────────────────────────────────

interface TimelineItem {
  key: string;
  kind: 'started' | 'detected' | 'cleared' | AlertActionType;
  at: string;
  title: string;
  actor?: string;
  note?: string;
  system?: boolean;
}

const ACTION_TITLE: Record<AlertActionType, string> = {
  acknowledge: 'Acknowledged',
  note: 'Note added',
  resolve: 'Resolved',
  reopen: 'Reopened',
};

const DOT: Record<TimelineItem['kind'], string> = {
  started: 'bg-gray-500',
  detected: 'bg-red-400',
  cleared: 'bg-green-400',
  acknowledge: 'bg-blue-400',
  note: 'bg-gray-300',
  resolve: 'bg-green-500',
  reopen: 'bg-amber-400',
};

function buildTimeline(alert: Alert): TimelineItem[] {
  const lead = Date.parse(alert.detectedAt) - Date.parse(alert.startedAt);
  const items: TimelineItem[] = [
    {
      key: 'detected',
      kind: 'detected',
      at: alert.detectedAt,
      title: 'Fault detected',
      note:
        lead >= 60_000
          ? `Condition began at ${formatDateTime(alert.startedAt)}; the rule fired after ${formatDuration(lead)}.`
          : undefined,
    },
  ];
  for (const a of alert.actions) {
    // The system re-raises an alert that was resolved while its fault was still present.
    const bySystem = a.actor.trim().toLowerCase() === 'system';
    const title =
      bySystem && a.action === 'reopen' ? 'Re-raised automatically' : ACTION_TITLE[a.action] ?? a.action;
    items.push({
      key: a.id,
      kind: a.action,
      at: a.createdAt,
      title,
      actor: bySystem ? undefined : a.actor,
      note: a.note ?? (bySystem && a.action === 'reopen' ? 'The fault was still present 15 minutes after the alert was resolved.' : undefined),
      system: bySystem,
    });
  }
  if (alert.clearedAt) {
    const how =
      alert.faultType === 'sensor-offline'
        ? 'Reporting resumed.'
        : alert.faultType === 'elevator-fault'
          ? 'The car is moving again.'
          : alert.faultType === 'fire-alarm'
            ? 'The point is no longer in alarm.'
            : 'Readings are back inside limits.';
    items.push({ key: 'cleared', kind: 'cleared', at: alert.clearedAt, title: 'Returned to normal', note: how });
  }
  // Strictly by time; entries with the same timestamp keep their logical order.
  const time = (iso: string) => {
    const t = Date.parse(iso);
    return Number.isNaN(t) ? 0 : t;
  };
  return items
    .map((it, i) => ({ it, i }))
    .sort((a, b) => time(a.it.at) - time(b.it.at) || a.i - b.i)
    .map(({ it }) => it);
}

// ─── Detail ──────────────────────────────────────────────────────────────────

export default function AlertDetail({ alert, building, sensorStatus, now, refreshKey, onBack, origin = 'test', realWorld = null }: Props) {
  // Defaults to the signed-in user's name; a name typed here is remembered and wins.
  const { value: actorValue, actor, placeholder: actorPlaceholder, setName: setStoredActor } = useOperatorName();

  const [note, setNote] = useState('');
  const [resolution, setResolution] = useState('');
  const [pending, setPending] = useState<AlertActionType | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);

  const act = async (action: AlertActionType, text?: string): Promise<boolean> => {
    setPending(action);
    setActionError(null);
    try {
      await postAlertAction({
        buildingId: alert.buildingId,
        alertId: alert.id,
        action,
        actor,
        ...(text ? { note: text } : {}),
      });
      return true;
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'The action could not be saved');
      return false;
    } finally {
      setPending(null);
    }
  };

  const sensorIndex = useMemo(() => {
    const map = new Map<string, { name: string; floorName: string; type: string }>();
    for (const f of building?.floors ?? []) {
      for (const s of f.sensors) map.set(s.id, { name: s.name, floorName: f.name, type: SENSOR_LABELS[s.type] });
    }
    return map;
  }, [building]);
  const nodeIndex = useMemo(() => {
    const map = new Map<string, { name: string; description: string; nodeType: string; system: string }>();
    for (const sys of building?.systems ?? []) {
      for (const n of sys.nodes) {
        map.set(n.id, { name: n.name, description: n.description, nodeType: n.nodeType, system: SENSOR_LABELS[n.systemType] });
      }
    }
    return map;
  }, [building]);

  const timeline = useMemo(() => buildTimeline(alert), [alert]);
  const resolved = alert.workflow === 'resolved';
  const active = alert.condition === 'active';
  const threshold = alert.threshold;
  const kind = threshold?.kind ?? 'limit';
  // Resolved while the fault is present: it comes back by itself unless the fault goes away.
  const reraiseAt = resolved && active && alert.reraiseAt ? alert.reraiseAt : null;
  // Durations are whole minutes from startedAt to clearedAt (or now) — the same rule the engine's text uses.
  const faultEnd = alert.clearedAt ? Date.parse(alert.clearedAt) : now;
  const stuckFor = faultEnd ? formatDuration(faultEnd - Date.parse(alert.startedAt)) : '';
  const busy = pending !== null;

  return (
    <article
      data-testid="alert-detail"
      data-alert-id={alert.id}
      data-workflow={alert.workflow}
      data-condition={alert.condition}
      data-severity={alert.severity}
      aria-label={`Alert: ${alert.title}`}
      className="space-y-4"
    >
      {/* Header */}
      <header className="rounded-lg border border-gray-800 bg-[#111118] p-4">
        {onBack && (
          <button
            type="button"
            onClick={onBack}
            data-testid="alert-detail-back"
            className="-ml-1 mb-3 inline-flex min-h-[40px] items-center gap-1 rounded px-1 text-sm text-blue-400 hover:text-blue-300 focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-400 lg:hidden"
          >
            <svg className="h-4 w-4" fill="none" stroke="currentColor" viewBox="0 0 24 24" aria-hidden="true">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M15 19l-7-7 7-7" />
            </svg>
            All alerts
          </button>
        )}
        <div className="flex flex-wrap items-center gap-2">
          <SeverityBadge severity={alert.severity} testId="alert-severity" size="md" />
          <WorkflowChip workflow={alert.workflow} />
          <span className="text-xs text-gray-500">{SENSOR_LABELS[alert.sensorType] ?? alert.sensorType}</span>
        </div>
        <h2 data-testid="alert-title" className="mt-3 text-xl font-semibold leading-tight text-white">
          {alert.title}
        </h2>
        <p data-testid="alert-summary" className="mt-1.5 text-sm leading-relaxed text-gray-300">
          {alert.summary}
        </p>
        <p data-testid="alert-location" className="mt-3 flex items-start gap-1.5 text-sm text-gray-300">
          <svg className="mt-0.5 h-4 w-4 flex-shrink-0 text-gray-500" fill="none" stroke="currentColor" strokeWidth={1.5} viewBox="0 0 24 24" aria-hidden="true">
            <path strokeLinecap="round" strokeLinejoin="round" d="M15 10.5a3 3 0 11-6 0 3 3 0 016 0z" />
            <path strokeLinecap="round" strokeLinejoin="round" d="M19.5 10.5c0 7.142-7.5 11.25-7.5 11.25S4.5 17.642 4.5 10.5a7.5 7.5 0 1115 0z" />
          </svg>
          <span>{alertLocation(alert)}</span>
        </p>

        <div
          data-testid="alert-condition"
          data-condition={alert.condition}
          className={`mt-3 flex flex-wrap items-center gap-x-2 gap-y-1 rounded-md border px-3 py-2 text-sm ${
            active ? 'border-red-500/30 bg-red-500/5 text-gray-200' : 'border-green-500/40 bg-green-500/10 text-green-100'
          }`}
        >
          {active ? (
            <>
              <span className="h-2 w-2 flex-shrink-0 rounded-full bg-red-400 animate-pulse" aria-hidden="true" />
              <strong className="font-semibold">Active</strong>
              <span className="text-gray-400">
                — fault present since {formatDateTime(alert.startedAt)}
                {now ? ` (${formatDuration(now - Date.parse(alert.startedAt))})` : ''}
              </span>
            </>
          ) : (
            <>
              <svg className="h-4 w-4 flex-shrink-0 text-green-300" viewBox="0 0 12 12" fill="none" stroke="currentColor" strokeWidth={2} aria-hidden="true">
                <path d="M2 6.5 4.8 9 10 3" strokeLinecap="round" strokeLinejoin="round" />
              </svg>
              <strong className="font-semibold">Returned to normal</strong>
              <span className="text-green-200/80">
                {alert.clearedAt ? `at ${formatDateTime(alert.clearedAt)}` : ''} — began {formatDateTime(alert.startedAt)}
                {alert.clearedAt ? `, lasted ${formatDuration(Date.parse(alert.clearedAt) - Date.parse(alert.startedAt))}` : ''}
                {resolved ? '' : '. Still needs to be resolved.'}
              </span>
            </>
          )}
        </div>

        {reraiseAt && (
          <p
            data-testid="alert-reraise"
            className="mt-2 rounded-md border border-amber-500/50 bg-amber-500/10 px-3 py-2 text-sm text-amber-100"
          >
            <strong className="font-semibold">Resolved while the fault is still present.</strong> It will be re-raised
            automatically at {formatClock(reraiseAt)} ({formatUntil(reraiseAt, now)}) if the fault persists.
          </p>
        )}

        <div className="mt-4 flex flex-wrap items-center gap-2">
          {!resolved && (
            <button
              type="button"
              data-testid="alert-ack-button"
              disabled={busy || alert.workflow !== 'new'}
              onClick={() => void act('acknowledge')}
              className={`${btnBase} bg-blue-600 text-white hover:bg-blue-500`}
            >
              {alert.workflow === 'new' ? (pending === 'acknowledge' ? 'Acknowledging…' : 'Acknowledge') : 'Acknowledged'}
            </button>
          )}
          {resolved && (
            <button
              type="button"
              data-testid="alert-reopen-button"
              disabled={busy}
              onClick={() => void act('reopen')}
              className={`${btnBase} border border-amber-500/60 text-amber-200 hover:bg-amber-500/10`}
            >
              {pending === 'reopen' ? 'Reopening…' : 'Reopen alert'}
            </button>
          )}
          <FaultFocusLink subject={{ kind: 'alert', id: alert.id }} testId="alert-fault-focus" />
          {/* Secondary to "View fault in 3D" (what is affected): this one only locates the single point and opens its panel. */}
          <Link
            href={sensorHref(alert.sensorId)}
            data-testid="alert-view-3d"
            title="Open the 3D view on this one measuring point, with its readings — without the fault focus"
            className={`${btnBase} border border-gray-700 text-gray-300 hover:bg-white/5`}
          >
            <svg className="h-4 w-4" fill="none" stroke="currentColor" strokeWidth={1.5} viewBox="0 0 24 24" aria-hidden="true">
              <path strokeLinecap="round" strokeLinejoin="round" d="M12 21s-6.5-5.6-6.5-10.5a6.5 6.5 0 1113 0C18.5 15.4 12 21 12 21z" />
              <circle cx="12" cy="10.5" r="2.25" />
            </svg>
            Show this point in 3D
          </Link>
          {alert.runbook.length > 0 && (
            <button
              type="button"
              data-testid="alert-runbook-jump"
              onClick={() => document.getElementById('alert-runbook-section')?.scrollIntoView({ behavior: 'smooth', block: 'start' })}
              className={`${btnBase} border border-gray-700 text-gray-200 hover:bg-white/5 lg:hidden`}
            >
              Runbook ↓
            </button>
          )}
          {alert.workflow === 'new' && (
            <span className="text-xs text-gray-500">Acknowledge to show the team this alert is owned.</span>
          )}
        </div>
      </header>

      {/* Key numbers */}
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <div className="rounded-lg border border-gray-800 bg-[#111118] p-4">
          <div className="text-xs text-gray-500">Current value</div>
          <div
            data-testid="alert-current-value"
            className={`mt-1 text-3xl font-bold tabular-nums ${
              alert.currentValue === null ? 'text-gray-400' : active ? (alert.severity === 'critical' ? 'text-red-300' : 'text-amber-300') : 'text-green-300'
            }`}
          >
            {formatValue(alert.currentValue, alert.unit)}
          </div>
          <div className="mt-1 text-xs text-gray-500">
            {alert.currentValue === null ? 'The point is not reporting' : `Latest sample · ${alert.sensorName}`}
          </div>
          <SensorFreshness buildingId={alert.buildingId} sensorId={alert.sensorId} className="mt-1" />
        </div>

        {alert.threshold && (
          <div data-testid="alert-threshold" data-kind={kind} className="rounded-lg border border-gray-800 bg-[#111118] p-4">
            {kind === 'baseline' ? (
              <>
                <div className="text-xs text-gray-500">Expected now</div>
                <div className="mt-1 text-3xl font-bold tabular-nums text-white">
                  {typeof alert.threshold.expected === 'number' ? formatValue(alert.threshold.expected, alert.unit) : '—'}
                </div>
                <div className="mt-1 text-xs text-gray-300">
                  Alarm at {formatValue(alert.threshold.value, alert.unit)}
                  {typeof alert.threshold.expected === 'number'
                    ? ` (${alert.threshold.value >= alert.threshold.expected ? '+' : '−'}${formatValue(Math.abs(alert.threshold.value - alert.threshold.expected), alert.unit)})`
                    : ''}
                </div>
                <div className="mt-0.5 text-xs text-gray-500">Compared with the same time yesterday</div>
              </>
            ) : kind === 'stuck' ? (
              <>
                <div className="text-xs text-gray-500">{active ? 'Stuck reading' : 'Stuck reading (historical)'}</div>
                <div className={`mt-1 text-3xl font-bold tabular-nums ${active ? 'text-white' : 'text-gray-300'}`}>
                  {active ? 'No change' : 'Was stuck'}
                  {stuckFor ? ` for ${stuckFor}` : ''}
                </div>
                <div className="mt-1 text-xs text-gray-400">
                  {active ? alert.threshold.label : 'The reading is changing again.'}
                </div>
              </>
            ) : alert.unit === 'status' ? (
              <>
                <div className="text-xs text-gray-500">Alarm condition</div>
                <div className="mt-1 text-3xl font-bold text-white">Any trip</div>
                <div className="mt-1 text-xs text-gray-400">A binary point: it alarms the moment it reads Alarm — no delay.</div>
              </>
            ) : (
              <>
                <div className="text-xs text-gray-500">Alarm limit</div>
                <div className="mt-1 text-3xl font-bold tabular-nums text-white">
                  {formatValue(alert.threshold.value, alert.unit)}
                </div>
                <div className="mt-1 text-xs text-gray-400">
                  {alert.threshold.label} · alarms when {alert.threshold.direction}
                </div>
              </>
            )}
          </div>
        )}

        {alert.prediction && (
          <div
            data-testid="alert-prediction"
            className={`rounded-lg border border-amber-500/40 bg-amber-500/5 p-4 ${alert.threshold ? 'sm:col-span-2' : ''}`}
          >
            <div className="text-xs text-amber-200/80">Prediction</div>
            <div className="mt-1 text-2xl font-bold tabular-nums text-amber-200">
              {!active
                ? 'No longer projected'
                : formatUntil(alert.prediction.breachAt, now) === 'now'
                  ? 'Limit reached'
                  : `Limit ${formatUntil(alert.prediction.breachAt, now)}`}
            </div>
            <div className="mt-1 text-xs text-gray-300">
              {active ? 'Projected' : 'Was projected'} to cross {formatValue(alert.prediction.threshold, alert.unit)} at{' '}
              {formatDateTime(alert.prediction.breachAt)}
              {alert.onsetAt ? ` · drift began ≈ ${formatDateTime(alert.onsetAt)}` : ''}
            </div>
          </div>
        )}
      </div>

      {/* Chart */}
      <section className="rounded-lg border border-gray-800 bg-[#111118] p-4">
        <p className="mb-2 flex items-center gap-1.5 text-[11px] text-gray-400" data-testid="alert-origin">
          <OriginIcon origin={origin} />
          {origin === 'real' ? 'Readings fed by the building' : 'Readings are generated test data'}
        </p>
        <AlertChart alert={alert} refreshKey={refreshKey} />
        <SystemRealContext type={alert.sensorType} data={realWorld} className="mt-3 border-t border-gray-800 pt-3" />
      </section>

      <div className="grid grid-cols-1 gap-4 xl:grid-cols-2">
        <Section title="Evidence — what the engine saw">
          <ul data-testid="alert-evidence" className="space-y-2">
            {alert.evidence.map((e, i) => (
              <li key={i} className="flex gap-2 text-sm leading-snug text-gray-200">
                <span className="mt-1.5 h-1.5 w-1.5 flex-shrink-0 rounded-full bg-gray-500" aria-hidden="true" />
                <span>{e}</span>
              </li>
            ))}
          </ul>
        </Section>
        <Section title="Impact">
          <p data-testid="alert-impact" className="text-sm leading-relaxed text-gray-200">
            {alert.impact}
          </p>
        </Section>
      </div>

      <AlertCost alert={alert} building={building} now={now} readings={origin} />

      <Runbook alert={alert} />

      {/* Related */}
      <Section title="Related points and upstream equipment">
        <div data-testid="alert-related" className="grid grid-cols-1 gap-4 md:grid-cols-2">
          <div>
            <div className="mb-2 text-xs text-gray-500">Points worth checking</div>
            {alert.relatedSensorIds.length === 0 ? (
              <p className="text-sm text-gray-500">No related points.</p>
            ) : (
              <ul className="space-y-1.5">
                {alert.relatedSensorIds.map((id) => {
                  const s = sensorIndex.get(id);
                  const status: LiveStatus = sensorStatus[id] ?? 'normal';
                  return (
                    <li key={id}>
                      <Link
                        href={sensorHref(id)}
                        data-testid="related-sensor"
                        data-sensor-id={id}
                        className="flex items-center gap-2 rounded-md border border-gray-800 bg-[#0d0d14] px-3 py-2 text-sm hover:border-gray-600 focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-400"
                      >
                        <span className="h-2 w-2 flex-shrink-0 rounded-full" style={{ backgroundColor: STATUS_HEX[status] }} aria-hidden="true" />
                        <span className="min-w-0 flex-1">
                          <span className="block truncate text-gray-100">{s?.name ?? id}</span>
                          <span className="block truncate text-[11px] text-gray-500">
                            {s ? `${s.floorName} · ${s.type}` : 'Point'} · {statusLabel(status)}
                          </span>
                        </span>
                        <span className="flex-shrink-0 text-[11px] text-blue-400">3D →</span>
                      </Link>
                    </li>
                  );
                })}
              </ul>
            )}
          </div>
          <div>
            <div className="mb-2 text-xs text-gray-500">Upstream equipment</div>
            {alert.relatedNodeIds.length === 0 ? (
              <p className="text-sm text-gray-500">No upstream equipment is mapped for this point.</p>
            ) : (
              <ul className="space-y-1.5">
                {alert.relatedNodeIds.map((id) => {
                  const n = nodeIndex.get(id);
                  return (
                    <li
                      key={id}
                      data-testid="related-node"
                      data-node-id={id}
                      className="rounded-md border border-gray-800 bg-[#0d0d14] px-3 py-2"
                    >
                      <div className="flex items-baseline justify-between gap-2">
                        <span className="text-sm text-gray-100">{n?.name ?? id}</span>
                        {n && <span className="flex-shrink-0 text-[10px] uppercase tracking-wide text-gray-500">{n.system} · {n.nodeType}</span>}
                      </div>
                      {n?.description && <div className="mt-0.5 text-[11px] leading-snug text-gray-500">{n.description}</div>}
                    </li>
                  );
                })}
              </ul>
            )}
          </div>
        </div>
      </Section>

      {/* Respond */}
      <Section title="Respond and record">
        <div className="space-y-4">
          <div className="max-w-xs">
            <label htmlFor="alert-actor" className="mb-1 block text-xs text-gray-400">
              Your name (recorded with every action)
            </label>
            <input
              id="alert-actor"
              data-testid="alert-actor-input"
              type="text"
              autoComplete="name"
              value={actorValue}
              onChange={(e) => setStoredActor(e.target.value)}
              placeholder={actorPlaceholder}
              className={inputCls}
            />
          </div>

          <form
            className="flex flex-col gap-2 sm:flex-row sm:items-end"
            onSubmit={(e) => {
              e.preventDefault();
              const text = note.trim();
              if (!text) return;
              void act('note', text).then((ok) => {
                if (ok) setNote('');
              });
            }}
          >
            <div className="flex-1">
              <label htmlFor="alert-note" className="mb-1 block text-xs text-gray-400">
                Add a note for the team
              </label>
              <input
                id="alert-note"
                data-testid="alert-note-input"
                type="text"
                value={note}
                onChange={(e) => setNote(e.target.value)}
                placeholder="e.g. Engineer dispatched, ETA 10 min"
                className={inputCls}
              />
            </div>
            <button
              type="submit"
              data-testid="alert-note-submit"
              disabled={busy || !note.trim()}
              className={`${btnBase} border border-gray-600 text-gray-100 hover:bg-white/5`}
            >
              {pending === 'note' ? 'Saving…' : 'Add note'}
            </button>
          </form>

          {!resolved ? (
            <form
              className="rounded-md border border-gray-800 bg-[#0d0d14] p-3"
              onSubmit={(e) => {
                e.preventDefault();
                const text = resolution.trim();
                if (!text) return;
                void act('resolve', text).then((ok) => {
                  if (ok) setResolution('');
                });
              }}
            >
              {active && (
                <div
                  data-testid="alert-resolve-warning"
                  role="note"
                  className="mb-3 flex gap-2 rounded-md border border-amber-500/60 bg-amber-500/15 px-3 py-2.5 text-sm text-amber-100"
                >
                  <svg className="mt-0.5 h-5 w-5 flex-shrink-0 text-amber-300" viewBox="0 0 20 20" fill="currentColor" aria-hidden="true">
                    <path d="M10 1.8 19 17.5H1L10 1.8zM9 7.5v5h2v-5H9zm0 6.3v2h2v-2H9z" />
                  </svg>
                  <span>
                    <strong className="font-semibold">The fault is still present.</strong> If you resolve now, the alert
                    will be re-raised automatically in 15 min if the fault persists.
                  </span>
                </div>
              )}
              <label htmlFor="alert-resolve" className="mb-1 block text-xs text-gray-400">
                Resolution note <span className="text-gray-500">(required — what was found and what fixed it)</span>
              </label>
              <textarea
                id="alert-resolve"
                data-testid="alert-resolve-note"
                rows={2}
                value={resolution}
                onChange={(e) => setResolution(e.target.value)}
                placeholder="e.g. Compressor rack breaker reset, temperature recovering"
                className={inputCls}
              />
              <div className="mt-2 flex flex-wrap items-center gap-3">
                <button
                  type="submit"
                  data-testid="alert-resolve-confirm"
                  disabled={busy || !resolution.trim()}
                  className={`${btnBase} bg-green-600 text-white hover:bg-green-500`}
                >
                  {pending === 'resolve' ? 'Resolving…' : active ? 'Resolve anyway' : 'Resolve alert'}
                </button>
              </div>
            </form>
          ) : (
            <p className="text-sm text-gray-400">
              This alert is resolved and in history. Reopen it from the top of this page if the problem is back.
            </p>
          )}

          {actionError && (
            <p role="alert" data-testid="alert-action-error" className="rounded-md border border-red-500/40 bg-red-500/10 px-3 py-2 text-sm text-red-200">
              {actionError}
            </p>
          )}
        </div>
      </Section>

      {/* Timeline */}
      <Section title="Timeline">
        <ol data-testid="alert-timeline" className="relative space-y-4 pl-5">
          <span className="absolute bottom-1 left-[5px] top-1 w-px bg-gray-800" aria-hidden="true" />
          {timeline.map((it) => (
            <li key={it.key} data-testid="timeline-entry" data-kind={it.kind} className="relative">
              <span className={`absolute -left-5 top-1.5 h-[11px] w-[11px] rounded-full ring-2 ring-[#111118] ${DOT[it.kind]}`} aria-hidden="true" />
              <div className="flex flex-wrap items-baseline gap-x-2">
                <span className="text-sm font-medium text-gray-100">{it.title}</span>
                {it.actor && <span className="text-sm text-gray-300">by {it.actor}</span>}
                {it.system && <span className="rounded bg-white/5 px-1.5 py-0.5 text-[10px] uppercase tracking-wide text-gray-400">system</span>}
                <time dateTime={it.at} className="text-xs text-gray-500" title={new Date(it.at).toLocaleString()}>
                  {formatDateTime(it.at)}
                  {formatAgo(it.at, now) ? ` · ${formatAgo(it.at, now)}` : ''}
                </time>
              </div>
              {it.note && <p className="mt-0.5 whitespace-pre-wrap text-sm leading-snug text-gray-400">{it.note}</p>}
            </li>
          ))}
        </ol>
      </Section>
    </article>
  );
}

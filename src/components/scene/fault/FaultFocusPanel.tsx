'use client';

/**
 * The fault focus panel: what is wrong, what it touches, what the readings
 * say right now (and how old they are), where the work stands and what to do
 * next. It takes the place of the structure window while a problem is in
 * focus; on a phone it is a bottom sheet.
 */
import { useEffect, useMemo, useState } from 'react';
import Link from 'next/link';
import { SENSOR_COLORS, type TelemetryPoint } from '@/types';
import type { BuildingConfig, SensorConfig } from '@/lib/buildingSchema';
import { describeFreshness, formatMoney } from '@/lib/platform';
import { useSession } from '@/lib/platform/client';
import { DEFAULT_OPERATOR, OPERATOR_KEY, postAlertAction, useNow, useStoredString, type UseAlerts } from '@/lib/monitoring/client';
import type { Alert, AlertsResponse, Severity } from '@/lib/monitoring/types';
import type { Prediction } from '@/lib/predict/types';
import { useExpected } from '@/lib/predict/client';
import { predictionParts } from '@/lib/predict/text';
import {
  BASIS_LABEL,
  ROLE_LABEL,
  panelActions,
  summariseFocus,
  type FaultFocus,
  type FocusCost,
  type FocusIncident,
  type FocusRole,
  type FocusSubject,
} from '@/lib/faultFocus';
import { SeverityIcon } from '@/components/monitoring/AlertBits';
import SensorTrendChart from '@/components/monitoring/SensorTrendChart';
import { sensorLimits } from '@/components/monitoring/sensorLimits';
import { SEVERITY_META, formatDateTime, formatValue, isActive } from '@/components/monitoring/format';
import { OriginIcon, sensorOrigin } from '@/components/DataOrigin';
import { ROLE_STYLE, focusItems, itemColour, itemKey, itemRole, type FocusItem, type ItemRef } from './focusStyle';

const TREND_HOURS = 6;
/** Readings sit on a five-minute grid. */
const GRID_MS = 300_000;
const GROUP_PREVIEW = 4;

interface ReadingAge {
  observedAt: string | null;
  cadenceSeconds: number;
}

/**
 * When a point's latest reading was taken. For points on stored readings the
 * alerts response says so per sensor (`sensorFreshness`, team B); every other
 * reading is generated on the five-minute grid, so it is as old as the
 * response's place on that grid.
 */
function readingAge(data: AlertsResponse | null, sensorId: string): ReadingAge {
  const grid = { observedAt: null, cadenceSeconds: GRID_MS / 1000 };
  if (!data) return grid;
  const stored = (data as unknown as { sensorFreshness?: Record<string, { lastSampleAt?: string | null; expectedCadenceSeconds?: number }> }).sensorFreshness?.[sensorId];
  if (stored) {
    const cadence = typeof stored.expectedCadenceSeconds === 'number' && stored.expectedCadenceSeconds > 0 ? stored.expectedCadenceSeconds : grid.cadenceSeconds;
    return { observedAt: typeof stored.lastSampleAt === 'string' ? stored.lastSampleAt : null, cadenceSeconds: cadence };
  }
  const t = Date.parse(data.generatedAt);
  return { ...grid, observedAt: Number.isFinite(t) ? new Date(Math.floor(t / GRID_MS) * GRID_MS).toISOString() : null };
}

function FreshnessLabel({ at, cadenceSeconds = GRID_MS / 1000, now }: { at: string | null; cadenceSeconds?: number; now: number }) {
  const view = describeFreshness({ observedAt: at, expectedCadenceSeconds: cadenceSeconds }, now || Date.parse(at ?? '') || 0);
  const tone = view.status === 'stale' ? 'text-orange-300' : view.status === 'late' ? 'text-amber-200' : 'text-gray-500';
  return (
    <span data-testid="focus-freshness" data-freshness={view.status} className={tone}>
      {view.status === 'stale' ? '⚠ stale — ' : view.status === 'late' ? 'late — ' : ''}
      {view.label}
    </span>
  );
}

/** The last hours of one point, with its expected band (and projection when it has an early warning). */
function FocusTrend({ sensor, refreshKey, buildingId }: { sensor: SensorConfig; refreshKey: string; buildingId: string }) {
  const id = sensor.id;
  const [loaded, setLoaded] = useState<{ id: string; from: number; to: number; data: TelemetryPoint[]; failed: boolean } | null>(null);
  useEffect(() => {
    let stale = false;
    const to = Math.floor(Date.now() / GRID_MS) * GRID_MS;
    const from = to - TREND_HOURS * 3_600_000;
    fetch(`/api/telemetry?sensorId=${encodeURIComponent(id)}&from=${new Date(from).toISOString()}&to=${new Date(to).toISOString()}&interval=5`)
      .then((r) => (r.ok ? (r.json() as Promise<TelemetryPoint[]>) : Promise.reject(new Error(String(r.status)))))
      .then((d) => {
        if (!stale) setLoaded({ id, from, to, data: Array.isArray(d) ? d : [], failed: false });
      })
      .catch(() => {
        if (!stale) setLoaded((prev) => (prev && prev.id === id ? prev : { id, from, to, data: [], failed: true }));
      });
    return () => {
      stale = true;
    };
  }, [id, refreshKey]);
  const current = loaded && loaded.id === id ? loaded : null;
  const expected = useExpected(buildingId, id, current?.from, current?.to, 5, refreshKey);
  return (
    <div className="h-36 w-full" data-testid="focus-trend" data-sensor-id={id}>
      {!current ? (
        <div className="flex h-full items-center justify-center text-[11px] text-gray-500">Loading the last {TREND_HOURS} h…</div>
      ) : current.failed ? (
        <div className="flex h-full items-center justify-center text-[11px] text-orange-300">Readings could not be loaded</div>
      ) : current.data.length === 0 ? (
        <div className="flex h-full items-center justify-center text-[11px] text-gray-500">No readings in the last {TREND_HOURS} h</div>
      ) : (
        <SensorTrendChart
          data={current.data}
          unit={sensor.unit}
          name={sensor.name}
          color={SENSOR_COLORS[sensor.type]}
          limits={sensorLimits(sensor)}
          from={current.from}
          to={current.to}
          compact
          expected={expected}
        />
      )}
    </div>
  );
}

const WORK_ORDER_LABEL: Record<string, string> = {
  requested: 'Requested',
  assigned: 'Assigned',
  in_progress: 'In progress',
  on_hold: 'On hold',
  completed: 'Completed',
  cancelled: 'Cancelled',
};
const INCIDENT_LABEL: Record<string, string> = {
  open: 'Open',
  investigating: 'Investigating',
  dispatched: 'Dispatched',
  in_progress: 'In progress',
  resolved: 'Resolved',
  closed: 'Closed',
};

interface Props {
  focus: FaultFocus;
  subject: FocusSubject;
  building: BuildingConfig;
  alerts: UseAlerts;
  alert: Alert | null;
  prediction: Prediction | null;
  incident: FocusIncident | null;
  /** Whether team C's incident screens answer (their links are left out otherwise). */
  incidentsAvailable: boolean;
  /** A cost estimate for the problem, when one is available. */
  cost: FocusCost | null;
  severity: Severity | null;
  current: ItemRef | null;
  /** The point whose trend is shown ("Open trend" in a context menu changes it). */
  trendSensorId: string | null;
  onGo: (item: ItemRef) => void;
  onMenu: (item: ItemRef, at: { x: number; y: number }) => void;
  /** Leave fault focus. */
  onClose: () => void;
  collapsed: boolean;
  onToggleCollapsed: () => void;
  layout: 'card' | 'sheet';
}

const SECTION = 'text-[10px] font-semibold uppercase tracking-wider text-gray-500';

export default function FaultFocusPanel({
  focus,
  subject,
  building,
  alerts,
  alert,
  prediction,
  incident,
  incidentsAvailable,
  cost,
  severity,
  current,
  trendSensorId,
  onGo,
  onMenu,
  onClose,
  collapsed,
  onToggleCollapsed,
  layout,
}: Props) {
  const { can, session } = useSession();
  const now = useNow();
  const data = alerts.data;
  const [expanded, setExpanded] = useState(false);
  const [openGroups, setOpenGroups] = useState<ReadonlySet<FocusRole>>(new Set());
  const [showLimits, setShowLimits] = useState(false);
  const [pending, setPending] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);
  const [storedActor] = useStoredString(OPERATOR_KEY);

  const items = useMemo(() => focusItems(focus), [focus]);
  const lines = useMemo(() => summariseFocus(focus), [focus]);
  const sensorConfigs = useMemo(() => {
    const map = new Map<string, SensorConfig>();
    for (const f of building.floors) for (const s of f.sensors) map.set(s.id, s);
    return map;
  }, [building]);

  const trendId = (trendSensorId && sensorConfigs.has(trendSensorId) ? trendSensorId : null) ?? focus.primarySensorId;
  const trendSensor = trendId ? sensorConfigs.get(trendId) ?? null : null;
  const refreshKey = data?.generatedAt ?? '';
  const realIncident = incident && !incident.derived ? incident : null;
  const workOrder = realIncident?.workOrder ?? null;

  // Money is shown only to a reader who may see it (the server leaves it out otherwise, too).
  const shownCost: FocusCost | null = can('financials.view') ? cost : null;

  const actions = panelActions({
    can,
    userId: session?.user.id ?? null,
    // What is actually shown: an early warning that has become an alarm is acted on as that alarm.
    subject: focus.subject,
    alert: alert ? { id: alert.id, workflow: alert.workflow } : null,
    incident,
    primaryNodeId: focus.primaryNodeId,
    incidentsAvailable,
  });

  const acknowledge = async () => {
    if (!alert) return;
    setPending(true);
    setActionError(null);
    try {
      const actor = (session && !session.demo ? session.user.name : storedActor?.trim()) || session?.user.name || DEFAULT_OPERATOR;
      await postAlertAction({ buildingId: alert.buildingId, alertId: alert.id, action: 'acknowledge', actor });
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'The action could not be saved');
    } finally {
      setPending(false);
    }
  };

  const sheet = layout === 'sheet';
  const shell = sheet
    ? `fixed inset-x-0 bottom-0 z-30 flex flex-col rounded-t-xl border-t border-gray-800 bg-[#111118]/95 backdrop-blur-md transition-[max-height] ${
        collapsed ? 'max-h-[3.5rem]' : expanded ? 'max-h-[85vh]' : 'max-h-[42vh]'
      }`
    : `absolute right-4 top-[4.5rem] z-20 flex w-[21rem] flex-col rounded-lg border border-gray-800 bg-[#111118]/95 shadow-2xl backdrop-blur-md ${
        collapsed ? '' : 'max-h-[calc(100%-5.5rem)]'
      }`;

  // (An early warning that is no longer there is shown as its point: `focus.subject` says which.)
  const tracing = focus.subject.kind === 'node' || focus.subject.kind === 'point';
  const tone = severity ? SEVERITY_META[severity] : null;
  const ofIncident = subject.kind === 'incident' && !!realIncident;
  const statusText = ofIncident
    ? `${SEVERITY_META[realIncident.severity].label} incident · ${INCIDENT_LABEL[realIncident.status] ?? realIncident.status} · ${realIncident.alertIds.length} alarm${realIncident.alertIds.length === 1 ? '' : 's'}`
    : alert
      ? `${SEVERITY_META[alert.severity].label} · ${isActive(alert) ? 'Fault present' : 'Returned to normal'} · ${alert.workflow === 'new' ? 'Not acknowledged' : alert.workflow === 'acknowledged' ? 'Acknowledged' : 'Resolved'}`
      : subject.kind === 'warning'
        ? prediction
          ? `Early warning · advisory, not an alarm · confidence ${prediction.confidence}`
          : 'No early warning on this point right now'
        : tracing
          ? 'Tracing — no fault'
          : 'Fault';
  const summaryText = ofIncident
    ? realIncident.summary
    : prediction && subject.kind === 'warning'
      ? `${prediction.sensorName} ${predictionParts(prediction).what} — ${predictionParts(prediction).values} — ${predictionParts(prediction).outlook}. ${prediction.reason}.`
      : alert?.summary ?? null;

  const groups = (['cause', 'subject', 'affected', 'downstream', 'upstream', 'evidence'] as const)
    .map((role) => ({ role, items: items.filter((i) => itemRole(i) === role) }))
    .filter((g) => g.items.length > 0);

  const row = (item: FocusItem) => {
    const role = itemRole(item);
    const key = itemKey(item);
    const isCurrent = !!current && itemKey(current) === key;
    const colour = itemColour(item, severity);
    const basis = item.kind === 'sensor' ? item.sensor.basis : item.node.basis;
    const reason = item.kind === 'sensor' ? item.sensor.reason : item.node.reason;
    const place = item.kind === 'sensor' ? item.sensor.floorName : item.node.floorName ?? '';
    const value = item.kind === 'sensor' && data?.latestValues ? data.latestValues[item.id] : undefined;
    const live = item.kind === 'sensor' ? item.sensor.status : 'unknown';
    return (
      <li
        key={key}
        data-testid="focus-item"
        data-item-id={item.id}
        data-item-kind={item.kind}
        data-role={role}
        data-basis={basis}
        data-current={isCurrent ? 'true' : undefined}
        className={`flex items-stretch rounded-md border ${isCurrent ? 'border-blue-500/70 bg-blue-500/10' : 'border-gray-800 bg-[#0d0d14]'}`}
      >
        <button
          type="button"
          data-testid="focus-item-go"
          onClick={() => onGo({ kind: item.kind, id: item.id })}
          title={`${reason}. Click to look at it.`}
          className="flex min-w-0 flex-1 items-start gap-2 rounded-l-md px-2 py-1.5 text-left hover:bg-white/5 focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-400"
        >
          <span aria-hidden="true" className="mt-0.5 w-3 flex-shrink-0 text-center text-[11px]" style={{ color: colour }}>{ROLE_STYLE[role].glyph}</span>
          <span className="min-w-0 flex-1">
            <span className="block truncate text-xs font-medium text-white">{item.kind === 'sensor' ? item.sensor.name : item.node.name}</span>
            {item.kind === 'sensor' && value !== undefined ? (
              <span className="flex flex-wrap items-center gap-x-1.5 text-[11px] leading-snug text-gray-300" data-testid="focus-live-value">
                <span className={`font-semibold tabular-nums ${live === 'alert' ? 'text-red-300' : live === 'warning' ? 'text-amber-300' : 'text-gray-100'}`}>
                  {value === null ? 'Offline' : formatValue(value, item.sensor.unit)}
                </span>
                <span className={live === 'alert' ? 'text-red-300' : live === 'warning' ? 'text-amber-300' : 'text-gray-400'}>
                  {live === 'alert' ? '⬣ In alarm' : live === 'warning' ? '▲ Warning' : live === 'normal' ? 'Normal' : ''}
                </span>
                <FreshnessLabel at={readingAge(data, item.id).observedAt} cadenceSeconds={readingAge(data, item.id).cadenceSeconds} now={now} />
                <OriginIcon origin={sensorOrigin(data, item.id)} className="!h-3 !w-3" />
              </span>
            ) : null}
            <span className="block truncate text-[10px] text-gray-500">
              {place}
              {place ? ' · ' : ''}
              {BASIS_LABEL[basis]}
            </span>
          </span>
        </button>
        <button
          type="button"
          data-testid="focus-item-menu"
          aria-haspopup="menu"
          aria-label={`Actions for ${item.kind === 'sensor' ? item.sensor.name : item.node.name}`}
          title="Actions"
          onClick={(e) => {
            const r = e.currentTarget.getBoundingClientRect();
            onMenu({ kind: item.kind, id: item.id }, { x: r.left - 200, y: r.bottom + 4 });
          }}
          className="flex w-8 flex-shrink-0 items-center justify-center rounded-r-md border-l border-gray-800 text-gray-400 hover:bg-white/5 hover:text-gray-100 focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-400"
        >
          <span aria-hidden="true">⋯</span>
        </button>
      </li>
    );
  };

  const btnBase =
    'inline-flex min-h-[36px] items-center justify-center rounded-md px-3 text-xs font-medium focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-400 disabled:opacity-50';

  return (
    <section
      data-testid="fault-focus-panel"
      data-hud="focus-panel"
      data-collapsed={collapsed ? 'true' : 'false'}
      aria-label={`Fault focus: ${focus.title}`}
      className={shell}
    >
      {sheet && !collapsed && (
        <button
          type="button"
          onClick={() => setExpanded((v) => !v)}
          aria-expanded={expanded}
          aria-label={expanded ? 'Shrink' : 'Expand'}
          className="flex w-full flex-shrink-0 justify-center pb-0.5 pt-1.5"
        >
          <span className="h-1 w-10 rounded-full bg-gray-600" aria-hidden="true" />
        </button>
      )}
      <header className="flex flex-shrink-0 items-start gap-2 px-3 py-2">
        <span className={`mt-0.5 flex-shrink-0 ${tone ? tone.text : 'text-gray-300'}`}>
          {severity ? <SeverityIcon severity={severity} /> : <span aria-hidden="true" className="block w-4 text-center text-sm leading-4">◆</span>}
        </span>
        <button
          type="button"
          onClick={onToggleCollapsed}
          aria-expanded={!collapsed}
          title={collapsed ? 'Show details' : 'Fold away'}
          className="min-w-0 flex-1 rounded text-left focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-400"
        >
          <span data-testid="focus-title" className={`block text-sm font-semibold leading-snug text-white ${collapsed ? 'truncate' : ''}`}>{focus.title}</span>
          <span data-testid="focus-status" className={`block text-[11px] ${collapsed ? 'truncate' : ''} ${tone ? tone.text : 'text-gray-400'}`}>
            {statusText}
            {(alert || realIncident?.simulated) && (
              <OriginIcon
                origin={realIncident?.simulated ? 'test' : sensorOrigin(data, alert?.sensorId ?? '')}
                className="ml-1.5 !h-3 !w-3"
                detail={realIncident?.simulated ? 'this incident comes from a simulated fault' : undefined}
              />
            )}
          </span>
        </button>
        <button
          type="button"
          onClick={onToggleCollapsed}
          aria-label={collapsed ? 'Show details' : 'Fold away'}
          className="flex h-8 w-8 flex-shrink-0 items-center justify-center rounded text-gray-400 hover:bg-white/5 hover:text-gray-200 focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-400"
        >
          <svg className={`h-3.5 w-3.5 transition-transform ${collapsed ? (sheet ? 'rotate-180' : '') : sheet ? '' : 'rotate-180'}`} fill="none" stroke="currentColor" viewBox="0 0 24 24" aria-hidden="true">
            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M19 9l-7 7-7-7" />
          </svg>
        </button>
        <button
          type="button"
          onClick={onClose}
          data-testid="focus-panel-close"
          aria-label="Leave fault focus"
          title="Leave fault focus (Esc)"
          className="flex h-8 w-8 flex-shrink-0 items-center justify-center rounded text-gray-400 hover:bg-white/5 hover:text-gray-200 focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-400"
        >
          <svg className="h-4 w-4" fill="none" stroke="currentColor" viewBox="0 0 24 24" aria-hidden="true">
            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" />
          </svg>
        </button>
      </header>

      {!collapsed && (
        <div className="min-h-0 flex-1 space-y-3 overflow-y-auto border-t border-gray-800 px-3 py-3">
          {summaryText && (
            <p className="text-xs leading-relaxed text-gray-300" data-testid="focus-summary">
              {summaryText}
            </p>
          )}

          {/* What is affected: one short line per role. */}
          <div data-testid="focus-affected">
            <div className={SECTION}>{tracing ? 'What is connected' : 'What is affected'}</div>
            <dl className="mt-1 space-y-0.5 text-xs">
              {lines.map((l) => (
                <div key={l.role} data-testid="focus-summary-line" data-role={l.role} className="flex gap-1.5">
                  <dt className="flex-shrink-0 text-gray-400">
                    <span aria-hidden="true" className="mr-1" style={{ color: l.role === 'cause' || l.role === 'affected' ? (tone?.hex ?? ROLE_STYLE[l.role].hex) : ROLE_STYLE[l.role].hex }}>
                      {ROLE_STYLE[l.role].glyph}
                    </span>
                    {l.label}:
                  </dt>
                  <dd className="min-w-0 text-gray-100">{l.text}</dd>
                </div>
              ))}
            </dl>
          </div>

          {workOrder && (
            <div data-testid="focus-work-order" data-status={workOrder.status} className="rounded-md border border-gray-800 bg-[#0d0d14] px-2.5 py-2">
              <div className={`${SECTION} flex items-center gap-1.5`}>
                Work order{workOrder.systemLabel ? ` · ${workOrder.systemLabel}` : ''}
                {workOrder.test && <OriginIcon origin="test" className="!h-3 !w-3" detail="the stand-in maintenance system" />}
              </div>
              <div className="mt-1 text-xs text-gray-100">
                <span className="font-semibold">{WORK_ORDER_LABEL[workOrder.status] ?? workOrder.status}</span>
                {workOrder.assignee ? <> · {workOrder.assignee.name}</> : <span className="text-gray-400"> · no technician yet</span>}
              </div>
              <div className="text-[11px] text-gray-400">
                {workOrder.eta ? <>Fix expected {formatDateTime(workOrder.eta)}</> : 'No ETA yet'}
                {workOrder.syncedAt && (
                  <>
                    {' · '}
                    <FreshnessLabel at={workOrder.syncedAt} cadenceSeconds={120} now={now} />
                  </>
                )}
              </div>
              {workOrder.latestNotes[0] && (
                <p className="mt-1 border-l-2 border-gray-700 pl-2 text-[11px] leading-snug text-gray-300" data-testid="focus-work-order-note">
                  “{workOrder.latestNotes[0].body}”{workOrder.latestNotes[0].author ? ` — ${workOrder.latestNotes[0].author}` : ''}
                </p>
              )}
            </div>
          )}

          {shownCost && (
            <div data-testid="focus-cost" className="rounded-md border border-gray-800 bg-[#0d0d14] px-2.5 py-2">
              <div className={`${SECTION} flex items-center gap-1.5`}>
                {shownCost.headline}
                {shownCost.origin === 'generated' && <OriginIcon origin="test" className="!h-3 !w-3" detail={shownCost.originLabel ?? 'includes demo estimates'} />}
                {shownCost.origin === 'real' && <OriginIcon origin="real" className="!h-3 !w-3" detail={shownCost.originLabel ?? undefined} />}
              </div>
              <div className="mt-0.5 text-xs font-semibold tabular-nums text-gray-100">{formatMoney(shownCost.money)}</div>
              <div className="text-[10px] text-gray-500">
                {shownCost.perHour ? `Each further hour adds ${formatMoney(shownCost.perHour)} · ` : ''}
                an estimate, as a range
                {shownCost.money.basis.length > 0 ? ` · rests on ${shownCost.money.basis.length} assumption${shownCost.money.basis.length === 1 ? '' : 's'}` : ''}
              </div>
            </div>
          )}

          {trendSensor && (
            <div>
              <div className={`${SECTION} flex items-center gap-1.5`}>
                <span className="truncate">Last {TREND_HOURS} h · {trendSensor.name}</span>
                <OriginIcon origin={sensorOrigin(data, trendSensor.id)} className="!h-3 !w-3" />
              </div>
              <FocusTrend sensor={trendSensor} refreshKey={refreshKey} buildingId={building.id} />
            </div>
          )}

          {/* Everything relevant, by role. The scene labels only the most important of these. */}
          <div data-testid="focus-list">
            {groups.map((g) => {
              const open = openGroups.has(g.role) || g.items.length <= GROUP_PREVIEW + 1;
              const shown = open ? g.items : g.items.slice(0, GROUP_PREVIEW);
              return (
                <div key={g.role} className="mb-2 last:mb-0" data-testid="focus-group" data-role={g.role}>
                  <div className={`${SECTION} mb-1`}>
                    {ROLE_LABEL[g.role]} <span className="font-normal tabular-nums text-gray-600">· {g.items.length}</span>
                  </div>
                  <ul className="space-y-1">{shown.map(row)}</ul>
                  {!open && (
                    <button
                      type="button"
                      onClick={() => setOpenGroups((prev) => new Set([...prev, g.role]))}
                      className="mt-1 rounded px-1 text-[11px] text-blue-400 hover:text-blue-300 focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-400"
                    >
                      + {g.items.length - GROUP_PREVIEW} more
                    </button>
                  )}
                </div>
              );
            })}
          </div>

          <div>
            <button
              type="button"
              data-testid="focus-limits-toggle"
              aria-expanded={showLimits}
              onClick={() => setShowLimits((v) => !v)}
              className="rounded text-[11px] text-gray-400 underline decoration-dotted underline-offset-2 hover:text-gray-200 focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-400"
            >
              How we know — and what the drawing cannot say
            </button>
            {showLimits && (
              <ul data-testid="focus-limits" className="mt-1 list-disc space-y-1 pl-4 text-[11px] leading-snug text-gray-400">
                {focus.limits.map((l) => (
                  <li key={l}>{l}</li>
                ))}
              </ul>
            )}
          </div>
        </div>
      )}

      {!collapsed && actions.length > 0 && (
        <footer data-testid="focus-actions" className="flex flex-shrink-0 flex-wrap items-center gap-1.5 border-t border-gray-800 px-3 py-2">
          {actions.map((a) =>
            a.href ? (
              <Link
                key={a.id}
                href={a.href}
                data-testid={`focus-action-${a.id}`}
                className={`${btnBase} ${a.primary ? 'bg-blue-600 text-white hover:bg-blue-500' : 'border border-gray-700 text-gray-200 hover:bg-white/5'}`}
              >
                {a.label}
              </Link>
            ) : (
              <button
                key={a.id}
                type="button"
                data-testid={`focus-action-${a.id}`}
                disabled={pending}
                onClick={() => void acknowledge()}
                className={`${btnBase} ${a.primary ? 'bg-blue-600 text-white hover:bg-blue-500' : 'border border-gray-700 text-gray-200 hover:bg-white/5'}`}
              >
                {pending ? 'Acknowledging…' : a.label}
              </button>
            ),
          )}
          {actionError && (
            <p role="alert" className="w-full text-[11px] text-red-300">{actionError}</p>
          )}
        </footer>
      )}
    </section>
  );
}

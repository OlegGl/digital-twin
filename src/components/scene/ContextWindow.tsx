'use client';

import { useEffect, useMemo, useState } from 'react';
import Link from 'next/link';
import { SENSOR_COLORS, SENSOR_LABELS, SensorType, type TelemetryPoint } from '@/types';
import type { UseAlerts } from '@/lib/monitoring/client';
import type { Alert } from '@/lib/monitoring/types';
import { GroupGlyph, groupTileClass, type GroupState } from '@/components/monitoring/HealthOverview';
import { SeverityIcon } from '@/components/monitoring/AlertBits';
import SensorTrendChart from '@/components/monitoring/SensorTrendChart';
import { headroom, limitSummary, sensorLimits } from '@/components/monitoring/sensorLimits';
import { SEVERITY_META, SEVERITY_RANK, STATUS_HEX, alertHref, formatValue, isActive, type LiveStatus } from '@/components/monitoring/format';
import { groupHealth, type SceneFloor, type SceneStructure } from './sceneNav';
import { SensorFreshness } from '@/components/Freshness';
import { OriginIcon, SensorsOrigin, sensorOrigin } from '@/components/DataOrigin';
import { StructureRealContext, SystemRealContext } from '@/components/realworld/RealWorld';
import type { RealWorldResponse } from '@/lib/realworld/types';
import { StructureModelLine } from '@/components/model/PlantModel';
import type { ModelResponse } from '@/lib/model';
import { PredictionOrigin, TrendGlyph } from '@/components/predict/EarlyWarnings';
import { useExpected, usePredictions } from '@/lib/predict/client';
import { predictionParts } from '@/lib/predict/text';

type SensorConfig = SceneFloor['floor']['sensors'][number];
interface Point {
  sensor: SensorConfig;
  floor: SceneFloor;
}

const TREND_HOURS = 6;

/** The last hours of one point, refreshed with every alerts poll. */
function PointTrend({ point, refreshKey, buildingId }: { point: Point; refreshKey: string; buildingId: string | undefined }) {
  const id = point.sensor.id;
  const [loaded, setLoaded] = useState<{ id: string; from: number; to: number; data: TelemetryPoint[]; failed: boolean } | null>(null);

  useEffect(() => {
    let stale = false;
    const to = Math.floor(Date.now() / 300_000) * 300_000;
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
    <div className="h-40 w-full" data-testid="scene-window-trend" data-sensor-id={id}>
      {!current ? (
        <div className="flex h-full items-center justify-center text-[11px] text-gray-500">Loading the last {TREND_HOURS} h…</div>
      ) : current.failed ? (
        <div className="flex h-full items-center justify-center text-[11px] text-orange-300">Readings could not be loaded</div>
      ) : current.data.length === 0 ? (
        <div className="flex h-full items-center justify-center text-[11px] text-gray-500">No readings in the last {TREND_HOURS} h</div>
      ) : (
        <SensorTrendChart
          data={current.data}
          unit={point.sensor.unit}
          name={point.sensor.name}
          color={SENSOR_COLORS[point.sensor.type]}
          limits={sensorLimits(point.sensor)}
          from={current.from}
          to={current.to}
          compact
          expected={expected}
        />
      )}
    </div>
  );
}

function StatusDot({ status }: { status: LiveStatus | 'offline' | 'awaiting' | null }) {
  if (status === 'alert') return <span className="inline-block h-2 w-2 flex-shrink-0 rotate-45 rounded-[1px] bg-red-500" aria-label="In alarm" />;
  if (status === 'warning') return <span className="inline-block h-2 w-2 flex-shrink-0 rounded-[1px] bg-amber-500" aria-label="Warning" />;
  if (status === 'awaiting') return <span className="inline-block h-2 w-2 flex-shrink-0 rounded-full border border-sky-300" aria-label="Awaiting resolve" />;
  if (status === 'offline') return <span className="inline-block h-2 w-2 flex-shrink-0 rounded-full border border-gray-400" aria-label="Offline" />;
  return <span className="inline-block h-2 w-2 flex-shrink-0 rounded-full" style={{ backgroundColor: status ? STATUS_HEX.normal : '#6b7280' }} aria-label={status ? 'Normal' : 'Unknown'} />;
}

interface Props {
  entry: SceneStructure;
  floor: SceneFloor | null;
  alerts: UseAlerts;
  /** Real public data about the site, when it has loaded. */
  realWorld?: RealWorldResponse | null;
  /** The behaviour model of the plant, when it has loaded. */
  model?: ModelResponse | null;
  selectedSensorId: string | null;
  /** Folded down to its title bar. */
  collapsed: boolean;
  onToggleCollapsed: () => void;
  /** Leave the structure (back to the site). */
  onClose: () => void;
  onFloor: (floorId: string | null) => void;
  /** Select a point in the scene and move the camera to it. */
  onShowPoint: (sensorId: string) => void;
  /** Desktop: px from the right edge (the sensor panel may sit beside it). Phone: a bottom sheet. */
  layout: 'card' | 'sheet';
  rightPx?: number;
}

/**
 * The focused structure's own small dashboard, floating over the scene: health,
 * open alerts, a tile per system and — one click deeper — that system's points
 * with a trend. Nothing here leaves the 3D view.
 */
export default function ContextWindow({
  entry,
  floor,
  alerts,
  realWorld = null,
  model = null,
  selectedSensorId,
  collapsed,
  onToggleCollapsed,
  onClose,
  onFloor,
  onShowPoint,
  layout,
  rightPx = 16,
}: Props) {
  const data = alerts.data;
  const scopeKey = `${entry.structure.id}|${floor?.floor.id ?? ''}`;
  // Drill-down belongs to one scope: moving to another structure or floor starts at the tiles again.
  const [drill, setDrill] = useState<{ scope: string; system: SensorType; sensorId: string | null } | null>(null);
  const [expanded, setExpanded] = useState(false);
  const current = drill && drill.scope === scopeKey ? drill : null;

  const points: Point[] = useMemo(
    () => (floor ? [floor] : entry.floors).flatMap((f) => f.floor.sensors.map((sensor) => ({ sensor, floor: f }))),
    [entry, floor],
  );
  const ids = useMemo(() => new Set(points.map((p) => p.sensor.id)), [points]);
  const health = groupHealth(data, alerts.open, ids);
  const open = alerts.open
    .filter((a) => ids.has(a.sensorId))
    .sort((a, b) => Number(!isActive(a)) - Number(!isActive(b)) || SEVERITY_RANK[a.severity] - SEVERITY_RANK[b.severity]);
  const awaiting = new Set(open.filter((a) => !isActive(a)).map((a) => a.sensorId));

  const statusOf = (id: string): LiveStatus | 'offline' | 'awaiting' | null => {
    if (!data) return null;
    const st = data.sensorStatus[id];
    if (st) return st;
    if (awaiting.has(id)) return 'awaiting';
    if (data.latestValues && data.latestValues[id] === null) return 'offline';
    return 'normal';
  };
  const rank = (p: Point) => {
    const st = statusOf(p.sensor.id);
    return st === 'alert' ? 0 : st === 'warning' ? 1 : st === 'awaiting' ? 2 : st === 'offline' ? 3 : 4;
  };
  /** Worst first, then whatever is closest to its limit. */
  const ordered = (list: Point[]) =>
    list
      .map((p, i) => ({ p, i, r: rank(p), room: headroom(p.sensor, data?.latestValues?.[p.sensor.id]) }))
      .sort((a, b) => a.r - b.r || a.room - b.room || a.i - b.i)
      .map((x) => x.p);

  const systems = Object.values(SensorType)
    .map((type) => {
      const own = points.filter((p) => p.sensor.type === type);
      if (own.length === 0) return null;
      const ownIds = new Set(own.map((p) => p.sensor.id));
      return { type, points: ordered(own), state: groupHealth(data, alerts.open, ownIds) };
    })
    .filter((x): x is { type: SensorType; points: Point[]; state: GroupState } => !!x);

  const floorIndex = floor ? entry.floors.indexOf(floor) : -1;
  const faultyFloors = new Set(
    entry.floors.filter((f) => f.floor.sensors.some((s) => data?.sensorStatus[s.id])).map((f) => f.floor.id),
  );
  const step = (delta: number) => {
    const next = floorIndex < 0 ? (delta > 0 ? 0 : entry.floors.length - 1) : floorIndex + delta;
    onFloor(next < 0 || next >= entry.floors.length ? null : entry.floors[next].floor.id);
  };

  const drillSystem = current ? systems.find((s) => s.type === current.system) ?? null : null;
  const charted = drillSystem ? drillSystem.points.find((p) => p.sensor.id === current?.sensorId) ?? drillSystem.points[0] : null;
  const refreshKey = data?.generatedAt ?? '';
  // Early warnings on points of this structure / floor (advisory, listed apart from the alerts).
  const predictions = usePredictions(data?.buildingId, refreshKey);
  const warnings = (predictions.data?.predictions ?? []).filter((p) => ids.has(p.sensorId));

  const sheet = layout === 'sheet';
  const shell = sheet
    ? `fixed inset-x-0 bottom-0 z-30 flex flex-col rounded-t-xl border-t border-gray-800 bg-[#111118]/95 backdrop-blur-md transition-[max-height] ${
        collapsed ? 'max-h-[3.25rem]' : expanded ? 'max-h-[85vh]' : 'max-h-[42vh]'
      }`
    : `absolute top-[4.5rem] z-20 flex w-[21rem] flex-col rounded-lg border border-gray-800 bg-[#111118]/95 shadow-2xl backdrop-blur-md ${
        collapsed ? '' : 'max-h-[calc(100%-5.5rem)]'
      }`;

  return (
    <section
      data-testid="scene-window"
      data-hud="window"
      data-structure-id={entry.structure.id}
      data-floor-id={floor?.floor.id ?? ''}
      data-status={health.status}
      data-collapsed={collapsed ? 'true' : 'false'}
      aria-label={`${entry.structure.name}${floor ? `, ${floor.floor.name}` : ''}`}
      className={shell}
      style={sheet ? undefined : { right: rightPx }}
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
      <header className="flex flex-shrink-0 items-center gap-2 px-3 py-2">
        <span className="flex-shrink-0"><GroupGlyph state={health} /></span>
        <button
          type="button"
          onClick={onToggleCollapsed}
          aria-expanded={!collapsed}
          title={collapsed ? 'Show details' : 'Fold away'}
          className="min-w-0 flex-1 rounded text-left focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-400"
        >
          <span className="block truncate text-sm font-semibold text-white">{floor ? `${entry.shortName} · ${floor.short}` : entry.shortName}</span>
          <span className="flex items-center gap-1.5 truncate text-[11px] text-gray-400">
            <span className="truncate">{health.label} · {points.length} points</span>
            <SensorsOrigin data={data} sensorIds={ids} />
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
          data-testid="scene-window-close"
          aria-label="Back to the whole site"
          title="Back to the whole site (Esc)"
          className="flex h-8 w-8 flex-shrink-0 items-center justify-center rounded text-gray-400 hover:bg-white/5 hover:text-gray-200 focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-400"
        >
          <svg className="h-4 w-4" fill="none" stroke="currentColor" viewBox="0 0 24 24" aria-hidden="true">
            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" />
          </svg>
        </button>
      </header>

      {!collapsed && (
        <div className="min-h-0 flex-1 space-y-3 overflow-y-auto border-t border-gray-800 px-3 py-3">
          {/* Floor stepper */}
          {entry.floors.length > 1 && (
            <div className="flex items-center gap-1.5" data-testid="floor-stepper">
              <button
                type="button"
                onClick={() => step(-1)}
                aria-label="Floor down"
                title="Floor down ( [ )"
                className="flex h-8 w-8 flex-shrink-0 items-center justify-center rounded border border-gray-700 text-gray-300 hover:bg-white/5 focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-400"
              >
                ▾
              </button>
              <select
                value={floor?.floor.id ?? ''}
                onChange={(e) => onFloor(e.target.value || null)}
                aria-label="Floor"
                className="h-8 min-w-0 flex-1 rounded border border-gray-700 bg-[#0d0d14] px-2 text-xs text-gray-100 focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-400"
              >
                <option value="">All {entry.floors.length} floors</option>
                {[...entry.floors].reverse().map((f) => (
                  <option key={f.floor.id} value={f.floor.id}>
                    {faultyFloors.has(f.floor.id) ? '● ' : ''}{f.short} — {f.floor.name}
                  </option>
                ))}
              </select>
              <button
                type="button"
                onClick={() => step(1)}
                aria-label="Floor up"
                title="Floor up ( ] )"
                className="flex h-8 w-8 flex-shrink-0 items-center justify-center rounded border border-gray-700 text-gray-300 hover:bg-white/5 focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-400"
              >
                ▴
              </button>
            </div>
          )}

          {/* Open alerts in this scope */}
          {!data ? (
            <p className="rounded border border-orange-500/40 bg-orange-950/40 px-2 py-1.5 text-[11px] text-orange-100">
              {alerts.error ? 'Monitoring data unavailable — status and values are not shown.' : 'Loading status…'}
            </p>
          ) : open.length > 0 ? (
            <ul className="space-y-1">
              {open.slice(0, 4).map((a: Alert) => {
                const m = SEVERITY_META[a.severity];
                const isCurrent = a.sensorId === selectedSensorId;
                return (
                  <li key={a.id} className={`flex items-stretch rounded-md border ${isCurrent ? 'border-blue-500/70 bg-blue-500/10' : 'border-gray-800 bg-[#0d0d14]'}`}>
                    <button
                      type="button"
                      data-testid="scene-window-alert"
                      data-sensor-id={a.sensorId}
                      onClick={() => onShowPoint(a.sensorId)}
                      title="Show this point"
                      className="flex min-w-0 flex-1 items-start gap-2 rounded-l-md px-2 py-1.5 text-left hover:bg-white/5 focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-400"
                    >
                      <span className={`mt-0.5 flex-shrink-0 ${isActive(a) ? m.text : 'text-sky-300'}`}>
                        <SeverityIcon severity={a.severity} className="h-3.5 w-3.5" />
                      </span>
                      <span className="min-w-0">
                        <span className="block truncate text-xs font-medium text-white">{a.title}</span>
                        <span className="block truncate text-[11px] text-gray-400">
                          <span className={isActive(a) ? m.text : 'text-sky-300'}>{isActive(a) ? m.label : 'Returned to normal'}</span>
                          {' · '}{formatValue(a.currentValue, a.unit)}
                        </span>
                      </span>
                    </button>
                    <Link
                      href={alertHref(a.id)}
                      title="Open the alert: runbook, history, acknowledge"
                      className="flex flex-shrink-0 items-center rounded-r-md border-l border-gray-800 px-2 text-[11px] text-blue-400 hover:bg-white/5 hover:text-blue-300 focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-400"
                    >
                      Alert →
                    </Link>
                  </li>
                );
              })}
              {open.length > 4 && <li className="px-1 text-[11px] text-gray-500">+ {open.length - 4} more open alerts here</li>}
            </ul>
          ) : null}

          {/* Early warnings in this scope: not alerts — points drifting away from expected */}
          {warnings.length > 0 && (
            <div data-testid="early-warnings" data-count={warnings.length}>
              <div className="mb-1 text-[10px] font-semibold uppercase tracking-wider text-gray-500">
                Early warnings <span className="font-normal normal-case tracking-normal text-gray-600">· advisory</span>
              </div>
              <ul className="space-y-1">
                {warnings.slice(0, 3).map((p) => {
                  const parts = predictionParts(p);
                  return (
                    <li key={p.sensorId}>
                      <button
                        type="button"
                        data-testid="early-warning"
                        data-sensor-id={p.sensorId}
                        data-kind={p.kind}
                        onClick={() => onShowPoint(p.sensorId)}
                        title={`${p.summary}. ${p.reason}. Click to show this point.`}
                        className={`flex w-full items-start gap-2 rounded-md border px-2 py-1.5 text-left hover:bg-sky-500/10 focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-400 ${
                          p.sensorId === selectedSensorId ? 'border-blue-500/70 bg-blue-500/10' : 'border-sky-500/30 bg-sky-500/[0.06]'
                        }`}
                      >
                        <span className="mt-0.5 text-sky-300"><TrendGlyph kind={p.kind} className="h-3.5 w-3.5" /></span>
                        <span className="min-w-0">
                          <span className="block truncate text-xs font-medium text-white">
                            <PredictionOrigin prediction={p} className="mr-1 !h-3 !w-3" />
                            {p.sensorName}
                          </span>
                          <span className="block text-[11px] leading-snug text-gray-300">{parts.what} — <span className="text-sky-100">{parts.outlook}</span></span>
                        </span>
                      </button>
                    </li>
                  );
                })}
                {warnings.length > 3 && <li className="px-1 text-[11px] text-gray-500">+ {warnings.length - 3} more early warnings here</li>}
              </ul>
            </div>
          )}

          {/* Systems, or one system's points */}
          {!drillSystem ? (
            <>
            <div className="grid grid-cols-2 gap-1.5">
              {systems.map(({ type, points: own, state }) => {
                const lead = own[0];
                const value = data?.latestValues ? data.latestValues[lead.sensor.id] : undefined;
                return (
                  <button
                    key={type}
                    type="button"
                    data-testid={`scene-system-${type}`}
                    data-status={state.status}
                    onClick={() => setDrill({ scope: scopeKey, system: type, sensorId: null })}
                    title={`${SENSOR_LABELS[type]}: ${state.label}`}
                    className={`rounded-md border p-2 text-left transition-all hover:brightness-125 focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-400 ${groupTileClass(state)}`}
                  >
                    <span className="flex items-center gap-1.5">
                      <span className="h-2.5 w-2.5 flex-shrink-0 rounded-sm" style={{ backgroundColor: SENSOR_COLORS[type] }} aria-hidden="true" />
                      <span className="truncate text-[11px] font-medium text-gray-100">{SENSOR_LABELS[type]}</span>
                      <span className="ml-auto text-[10px] tabular-nums text-gray-500">{own.length}</span>
                    </span>
                    <span className="mt-1 flex items-center gap-1 text-[11px]">
                      <GroupGlyph state={state} className="h-3 w-3" />
                      <span className="truncate font-semibold tabular-nums text-gray-100">
                        {value === undefined ? '—' : value === null ? 'Offline' : formatValue(value, lead.sensor.unit)}
                      </span>
                    </span>
                    <span className="block truncate text-[10px] text-gray-500" title={lead.sensor.name}>{lead.sensor.name}</span>
                  </button>
                );
              })}
            </div>
            {realWorld && <StructureRealContext data={realWorld} structureId={entry.structure.id} />}
            {model && <StructureModelLine model={model} structureId={entry.structure.id} />}
            </>
          ) : (
            <div data-testid="scene-window-drill" data-system={drillSystem.type}>
              <div className="mb-1.5 flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => setDrill(null)}
                  className="rounded px-1 text-[11px] text-blue-400 hover:text-blue-300 focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-400"
                >
                  ← Systems
                </button>
                <span className="h-2.5 w-2.5 rounded-sm" style={{ backgroundColor: SENSOR_COLORS[drillSystem.type] }} aria-hidden="true" />
                <span className="text-xs font-semibold text-white">{SENSOR_LABELS[drillSystem.type]}</span>
                <span className="ml-auto text-[10px] text-gray-500">{drillSystem.points.length} points</span>
              </div>
              {charted && (
                <div className="mb-2 rounded-md border border-gray-800 bg-[#0d0d14] p-2">
                  <div className="mb-1 flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <div className="truncate text-[11px] font-medium text-gray-100">
                        <OriginIcon origin={sensorOrigin(data, charted.sensor.id)} className="mr-1" />
                        {charted.sensor.name}
                      </div>
                      <div className="truncate text-[10px] text-gray-500">{charted.floor.short} · last {TREND_HOURS} h · {limitSummary(charted.sensor)}</div>
                      <SensorFreshness buildingId={data?.buildingId} sensorId={charted.sensor.id} />
                    </div>
                    <button
                      type="button"
                      data-testid="scene-window-show-point"
                      onClick={() => onShowPoint(charted.sensor.id)}
                      className="flex-shrink-0 rounded border border-gray-700 px-1.5 py-0.5 text-[10px] text-blue-300 hover:bg-white/5 focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-400"
                    >
                      Show in scene
                    </button>
                  </div>
                  <PointTrend point={charted} refreshKey={refreshKey} buildingId={data?.buildingId} />
                </div>
              )}
              <SystemRealContext type={drillSystem.type} data={realWorld} className="mb-2 !text-[11px]" />
              <ul className="max-h-52 space-y-0.5 overflow-y-auto pr-0.5">
                {drillSystem.points.map((p) => {
                  const value = data?.latestValues ? data.latestValues[p.sensor.id] : undefined;
                  const active = charted?.sensor.id === p.sensor.id;
                  return (
                    <li key={p.sensor.id}>
                      <button
                        type="button"
                        data-testid="scene-window-point"
                        data-sensor-id={p.sensor.id}
                        aria-pressed={active}
                        onClick={() => setDrill({ scope: scopeKey, system: drillSystem.type, sensorId: p.sensor.id })}
                        className={`flex w-full items-center gap-2 rounded px-1.5 py-1 text-left text-[11px] focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-400 ${
                          active ? 'bg-blue-500/15 text-white' : 'text-gray-300 hover:bg-white/5'
                        }`}
                      >
                        <StatusDot status={statusOf(p.sensor.id)} />
                        <span className="min-w-0 flex-1 truncate">{p.sensor.name}</span>
                        {!floor && <span className="flex-shrink-0 text-[10px] text-gray-500">{p.floor.short}</span>}
                        <SensorFreshness buildingId={data?.buildingId} sensorId={p.sensor.id} compact className="flex-shrink-0" />
                        <span className="w-[4.75rem] flex-shrink-0 text-right font-medium tabular-nums text-gray-100">
                          {value === undefined ? '—' : value === null ? 'Offline' : formatValue(value, p.sensor.unit)}
                        </span>
                      </button>
                    </li>
                  );
                })}
              </ul>
            </div>
          )}
        </div>
      )}
    </section>
  );
}

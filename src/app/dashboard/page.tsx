'use client';

import { useEffect, useMemo, useState } from 'react';
import Link from 'next/link';
import { useSelectedBuildingId } from '@/lib/buildingStore';
import type { BuildingConfig, SensorConfig } from '@/lib/buildingSchema';
import { useAlerts, useAlertsNow, useBuilding } from '@/lib/monitoring/client';
import EarlyWarnings from '@/components/predict/EarlyWarnings';
import MoneySummary from '@/components/costing/MoneySummary';
import OpenIncidentsBlock from '@/components/incidents/OpenIncidentsBlock';
import { useExpected, usePredictions } from '@/lib/predict/client';
import type { Alert } from '@/lib/monitoring/types';
import { SensorType, SENSOR_COLORS, SENSOR_LABELS, TelemetryPoint } from '@/types';
import { SiteConditions, SystemRealContext } from '@/components/realworld/RealWorld';
import type { RealWorldResponse } from '@/lib/realworld/types';
import { OriginIcon, OriginLegend, SensorsOrigin, sensorOrigin, type DataOrigin } from '@/components/DataOrigin';
import { useRealWorld } from '@/lib/realworld/client';
import { PlantModel } from '@/components/model/PlantModel';
import { SensorFreshness } from '@/components/Freshness';
import { useModel } from '@/lib/model/client';
import OtherLocations from '@/components/portfolio/OtherLocations';
import HealthOverview, { GroupGlyph, groupState, groupTileClass, silencedSensorIds } from '@/components/monitoring/HealthOverview';
import SensorTrendChart from '@/components/monitoring/SensorTrendChart';
import { headroom, limitSummary, sensorLimits } from '@/components/monitoring/sensorLimits';
import {
  alertHref,
  formatValue,
  isActive,
  placeParts,
  sensorHref,
  statusClasses,
  statusLabel,
  type LiveStatus,
} from '@/components/monitoring/format';

const RANGES = [
  { label: '1h', long: 'last hour', ms: 3_600_000 },
  { label: '6h', long: 'last 6 hours', ms: 21_600_000 },
  { label: '24h', long: 'last 24 hours', ms: 86_400_000 },
  { label: '7d', long: 'last 7 days', ms: 604_800_000 },
  { label: '30d', long: 'last 30 days', ms: 2_592_000_000 },
];

const intervalFor = (rangeMs: number) => (rangeMs > 7 * 86_400_000 ? 120 : rangeMs > 86_400_000 ? 60 : rangeMs > 3_600_000 ? 15 : 5);

interface Located {
  sensor: SensorConfig;
  place: string;
}

function locate(building: BuildingConfig): Located[] {
  const structures = new Map((building.structures ?? []).map((s) => [s.id, s.name]));
  return building.floors.flatMap((f) =>
    f.sensors.map((sensor) => ({
      sensor,
      place: placeParts(f.structureId ? structures.get(f.structureId) : undefined, f.name).join(' · '),
    })),
  );
}

// ── Telemetry for one sensor over a range ────────────────────────────────────

interface Series {
  key: string;
  from: number;
  to: number;
  data: TelemetryPoint[];
  failed: boolean;
}

function useTelemetry(sensorId: string, rangeMs: number): { series: Series | null } {
  const [series, setSeries] = useState<Series | null>(null);
  const key = `${sensorId}|${rangeMs}`;
  useEffect(() => {
    let stale = false;
    // Aligned to the sample grid so points sit on round times.
    const grid = intervalFor(rangeMs) * 60_000;
    const to = Math.floor(Date.now() / grid) * grid;
    const from = to - rangeMs;
    fetch(
      `/api/telemetry?sensorId=${encodeURIComponent(sensorId)}&from=${new Date(from).toISOString()}&to=${new Date(to).toISOString()}&interval=${intervalFor(rangeMs)}`,
    )
      .then((r) => (r.ok ? (r.json() as Promise<TelemetryPoint[]>) : Promise.reject(new Error(String(r.status)))))
      .then((data) => {
        if (!stale) setSeries({ key, from, to, data: Array.isArray(data) ? data : [], failed: false });
      })
      .catch(() => {
        if (!stale) setSeries({ key, from, to, data: [], failed: true });
      });
    return () => {
      stale = true;
    };
  }, [sensorId, rangeMs, key]);
  return { series: series && series.key === key ? series : null };
}

function ChartBody({
  located, rangeMs, compact, buildingId, refreshKey,
}: {
  located: Located;
  rangeMs: number;
  compact?: boolean;
  buildingId: string;
  /** Changes with every alerts poll, so the expected line and any projection stay current. */
  refreshKey: string;
}) {
  const { series } = useTelemetry(located.sensor.id, rangeMs);
  // What the point should be reading, behind what it is reading (periods up to 24 h).
  const expected = useExpected(buildingId, located.sensor.id, series?.from, series?.to, intervalFor(rangeMs), refreshKey);
  const limits = useMemo(() => sensorLimits(located.sensor), [located.sensor]);
  if (!series) {
    return <div className="flex h-full items-center justify-center text-sm text-gray-500 animate-pulse">Loading telemetry…</div>;
  }
  if (series.failed) {
    return <div className="flex h-full items-center justify-center text-sm text-orange-300">Telemetry unavailable</div>;
  }
  if (series.data.length === 0) {
    return <div className="flex h-full items-center justify-center text-sm text-gray-500">No samples in this period</div>;
  }
  return (
    <SensorTrendChart
      data={series.data}
      unit={located.sensor.unit}
      name={located.sensor.name}
      // Status colours are reserved for status: a trend line is always the neutral series colour.
      color="#38bdf8"
      limits={limits}
      from={series.from}
      to={series.to}
      compact={compact}
      expected={expected}
    />
  );
}

// ── Overview: one clearly named point per system ─────────────────────────────

const TREND_SYSTEMS: { type: SensorType; quantity: string }[] = [
  { type: SensorType.HVAC, quantity: 'Temperature' },
  { type: SensorType.ELECTRICAL, quantity: 'Electrical load' },
  { type: SensorType.WATER, quantity: 'Water flow' },
  { type: SensorType.GAS, quantity: 'Gas flow' },
];

/**
 * The point that represents a system on the overview: a point with an open
 * alert if there is one (fault present first), otherwise the largest service
 * (highest rating) for metered systems, otherwise the first zone.
 */
function representative(points: Located[], type: SensorType, open: Alert[]): { located: Located; why: string } | null {
  const mine = points.filter((p) => p.sensor.type === type);
  if (mine.length === 0) return null;
  const alert = [...open].sort((a, b) => Number(!isActive(a)) - Number(!isActive(b))).find((a) => a.sensorType === type);
  const alerted = alert && mine.find((p) => p.sensor.id === alert.sensorId);
  if (alerted) return { located: alerted, why: 'shown because it has an open alert' };
  if (type === SensorType.HVAC) {
    return { located: mine.find((p) => !p.sensor.role || p.sensor.role === 'zone-temp') ?? mine[0], why: 'one zone of ' + mine.length };
  }
  const largest = [...mine].sort((a, b) => b.sensor.max - a.sensor.max)[0];
  return { located: largest, why: `largest of ${mine.length} metered points` };
}

function TrendCard({
  quantity,
  pick,
  rangeMs,
  rangeLabel,
  alert,
  origin,
  onOpenSystem,
  buildingId,
  refreshKey,
}: {
  buildingId: string;
  refreshKey: string;
  origin: DataOrigin;
  quantity: string;
  pick: { located: Located; why: string };
  rangeMs: number;
  rangeLabel: string;
  alert?: Alert;
  onOpenSystem: () => void;
}) {
  const { sensor, place } = pick.located;
  return (
    <section className="rounded-lg border border-gray-800 bg-[#111118] p-3 sm:p-4" data-testid="trend-card" data-sensor-id={sensor.id}>
      <div className="mb-2 flex items-start justify-between gap-3">
        <div className="min-w-0">
          <h3 className="text-sm font-medium text-gray-100">
            <OriginIcon origin={origin} className="mr-1.5" />
            {quantity} — {sensor.name} <span className="font-normal text-gray-400">({sensor.unit})</span>
          </h3>
          <p className="mt-0.5 text-[11px] leading-snug text-gray-500">
            {place} · single point, {pick.why} · {rangeLabel}
          </p>
        </div>
        <div className="flex flex-shrink-0 flex-col items-end gap-1 text-[11px]">
          {alert && (
            <Link href={alertHref(alert.id)} className={`rounded px-1.5 py-0.5 font-medium ${isActive(alert) ? statusClasses(alert.severity === 'critical' ? 'alert' : 'warning') : 'bg-sky-500/15 text-sky-200'}`}>
              {isActive(alert) ? 'Open alert →' : 'Awaiting resolve →'}
            </Link>
          )}
          <button type="button" onClick={onOpenSystem} className="rounded text-blue-400 hover:text-blue-300 focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-400">
            All {SENSOR_LABELS[sensor.type]} points
          </button>
        </div>
      </div>
      <div className="h-52 w-full">
        <ChartBody located={pick.located} rangeMs={rangeMs} compact buildingId={buildingId} refreshKey={refreshKey} />
      </div>
    </section>
  );
}

// ── Sensor drill-down ────────────────────────────────────────────────────────

function SensorDrillDown({
  system,
  points,
  selected,
  onSelect,
  rangeMs,
  rangeLabel,
  sensorStatus,
  latestValues,
  openAlerts,
  realSensorIds,
  realWorld,
  buildingId,
  refreshKey,
}: {
  buildingId: string;
  refreshKey: string;
  realSensorIds: string[] | undefined;
  realWorld: RealWorldResponse | null;
  system: SensorType;
  points: Located[];
  selected: Located | null;
  onSelect: (id: string | null) => void;
  rangeMs: number;
  rangeLabel: string;
  /** Computed live status from /api/alerts; null while it is unknown. */
  sensorStatus: Record<string, 'warning' | 'alert'> | null;
  latestValues: Record<string, number | null> | null;
  openAlerts: Alert[];
}) {
  const color = SENSOR_COLORS[system];
  const liveStatus = (id: string): LiveStatus | null => (sensorStatus ? sensorStatus[id] ?? 'normal' : null);

  // Points whose alert has returned to normal but still awaits an operator's resolve.
  const awaitingIds = useMemo(
    () => new Set(openAlerts.filter((a) => !isActive(a)).map((a) => a.sensorId)),
    [openAlerts],
  );

  // In alarm first, then warnings, then awaiting resolve, then offline, then whatever is closest to its limit.
  const rows = useMemo(() => {
    const rank = (p: Located) => {
      const st = sensorStatus?.[p.sensor.id];
      if (st === 'alert') return 0;
      if (st === 'warning') return 1;
      if (awaitingIds.has(p.sensor.id)) return 2;
      if (latestValues && latestValues[p.sensor.id] === null) return 3;
      return 4;
    };
    return [...points]
      .map((p, i) => ({ p, i, rank: rank(p), room: headroom(p.sensor, latestValues?.[p.sensor.id]) }))
      .sort((a, b) => a.rank - b.rank || a.room - b.room || a.i - b.i)
      .map((x) => x.p);
  }, [points, sensorStatus, latestValues, awaitingIds]);

  return (
    <div data-testid="sensor-drilldown" className="mb-6 overflow-hidden rounded-lg border border-gray-800 bg-[#111118]">
      <div className="flex items-center gap-3 border-b border-gray-800 p-4">
        <div className="h-4 w-4 rounded-sm" style={{ backgroundColor: color }} />
        <h2 className="text-sm font-semibold text-white">{SENSOR_LABELS[system]} points</h2>
        <SensorsOrigin data={{ realSensorIds }} sensorIds={points.map((p) => p.sensor.id)} />
        <span className="text-xs text-gray-500">
          {points.length} total{!selected ? ' · in alarm first, then awaiting resolve, then closest to limit' : ''}
        </span>
        {selected && (
          <button
            type="button"
            onClick={() => onSelect(null)}
            className="ml-auto flex min-h-[44px] items-center px-3 text-xs text-blue-400 hover:text-blue-300"
          >
            ← Back to list
          </button>
        )}
      </div>

      <SystemRealContext type={system} data={realWorld} className="border-b border-gray-800 px-4 py-2" />

      {!selected ? (
        <div className="max-h-[32rem] divide-y divide-gray-800/50 overflow-y-auto">
          {rows.map(({ sensor, place }) => {
            const status = liveStatus(sensor.id);
            const known = !!latestValues && sensor.id in latestValues;
            const value = known ? latestValues![sensor.id] : undefined;
            return (
              <button
                key={sensor.id}
                type="button"
                data-testid="drilldown-sensor"
                data-sensor-id={sensor.id}
                data-status={status ?? 'unknown'}
                onClick={() => onSelect(sensor.id)}
                className="flex min-h-[52px] w-full items-center gap-3 px-4 py-2.5 text-left transition-colors hover:bg-[#16161f] active:bg-[#1a1a24]"
              >
                <div className="min-w-0 flex-1">
                  <div className="text-sm leading-snug text-white line-clamp-2">{sensor.name}</div>
                  <div className="text-[11px] leading-snug text-gray-500 line-clamp-2 sm:line-clamp-1">{place}</div>
                </div>
                <div className="flex-shrink-0 text-right">
                  <div className={`text-sm font-semibold tabular-nums ${value === null ? 'text-amber-300' : 'text-gray-100'}`}>
                    {value === undefined ? '—' : formatValue(value, sensor.unit)}
                  </div>
                  <div className="text-[11px] text-gray-500">{limitSummary(sensor)}</div>
                  <SensorFreshness buildingId={buildingId} sensorId={sensor.id} className="align-top" />
                </div>
                {status === 'normal' && awaitingIds.has(sensor.id) ? (
                  <span data-testid="drilldown-awaiting" className="w-[4.5rem] flex-shrink-0 rounded bg-sky-500/15 px-1.5 py-0.5 text-center text-[10px] font-medium leading-tight text-sky-200">
                    Awaiting resolve
                  </span>
                ) : (
                  <span className={`w-[4.5rem] flex-shrink-0 rounded px-1.5 py-0.5 text-center text-[10px] font-medium ${status ? statusClasses(status) : 'bg-white/5 text-gray-500'}`}>
                    {status ? statusLabel(status) : 'Unknown'}
                  </span>
                )}
                <svg className="h-4 w-4 flex-shrink-0 text-gray-600" fill="none" stroke="currentColor" viewBox="0 0 24 24" aria-hidden="true">
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M9 5l7 7-7 7" />
                </svg>
              </button>
            );
          })}
        </div>
      ) : (
        <SensorDetail
          located={selected}
          rangeMs={rangeMs}
          rangeLabel={rangeLabel}
          status={liveStatus(selected.sensor.id)}
          value={latestValues ? latestValues[selected.sensor.id] : undefined}
          alert={openAlerts.find((a) => a.sensorId === selected.sensor.id)}
          origin={sensorOrigin({ realSensorIds }, selected.sensor.id)}
          buildingId={buildingId}
          refreshKey={refreshKey}
        />
      )}
    </div>
  );
}

function SensorDetail({
  located,
  rangeMs,
  rangeLabel,
  status,
  value,
  alert,
  origin,
  buildingId,
  refreshKey,
}: {
  buildingId: string;
  refreshKey: string;
  origin: DataOrigin;
  located: Located;
  rangeMs: number;
  rangeLabel: string;
  status: LiveStatus | null;
  value: number | null | undefined;
  alert?: Alert;
}) {
  const { sensor, place } = located;
  return (
    <div className="p-4">
      <div className="mb-4 flex flex-col gap-2 sm:flex-row sm:items-center sm:gap-3">
        <div className="min-w-0">
          <h3 className="text-base font-semibold text-white"><OriginIcon origin={origin} className="mr-1.5" />{sensor.name}</h3>
          <p className="text-xs text-gray-500">{place}</p>
        </div>
        <span className={`self-start rounded px-2 py-1 text-xs sm:self-auto ${status ? statusClasses(status) : 'bg-white/5 text-gray-500'}`}>
          {status ? statusLabel(status) : 'Unknown'}
        </span>
        <Link href={sensorHref(sensor.id)} className="text-xs text-blue-400 hover:text-blue-300 sm:ml-auto">
          View in 3D →
        </Link>
      </div>

      {alert && (
        <Link
          href={alertHref(alert.id)}
          className={`mb-4 block rounded-lg border px-3 py-2 text-sm ${
            !isActive(alert)
              ? 'border-sky-500/40 bg-sky-500/10 text-sky-100'
              : alert.severity === 'critical'
                ? 'border-red-500/50 bg-red-500/10 text-red-100'
                : 'border-amber-500/50 bg-amber-500/10 text-amber-100'
          }`}
        >
          <span className="text-[10px] font-semibold uppercase tracking-wide">
            {alert.severity} alert · {isActive(alert) ? 'fault present' : 'returned to normal, awaiting resolve'}
          </span>
          <span className="block">{alert.title}</span>
          <span className="block text-xs opacity-80">Open the alert for the runbook →</span>
        </Link>
      )}

      <div className="mb-4 grid grid-cols-3 gap-3">
        {[
          { label: 'Current', value: value === undefined ? '—' : formatValue(value, sensor.unit) },
          { label: 'Alarm limit', value: limitSummary(sensor).replace(/^Limits? /, '') },
          { label: 'Instrument range', value: `${sensor.min} – ${formatValue(sensor.max, sensor.unit)}` },
        ].map((s) => (
          <div key={s.label} className="rounded-lg bg-[#0d0d14] p-2 text-center sm:p-3">
            <div className="text-[10px] text-gray-500">{s.label}</div>
            <div className="text-sm font-bold text-white sm:text-base">{s.value}</div>
          </div>
        ))}
      </div>

      <div className="mb-1 text-xs text-gray-500">
        {sensor.name} ({sensor.unit}) — {rangeLabel} <SensorFreshness buildingId={buildingId} sensorId={sensor.id} className="ml-1 align-bottom" />
      </div>
      <div className="h-60 w-full sm:h-72">
        <ChartBody located={located} rangeMs={rangeMs} buildingId={buildingId} refreshKey={refreshKey} />
      </div>
      <p className="mt-2 truncate font-mono text-[11px] text-gray-600">{sensor.id}</p>
    </div>
  );
}

// ── Page ─────────────────────────────────────────────────────────────────────

export default function Dashboard() {
  const [selectedId] = useSelectedBuildingId();
  const building = useBuilding(selectedId);
  const alerts = useAlerts(selectedId);
  const sensorStatus = alerts.data ? alerts.data.sensorStatus : null;
  const latestValues = alerts.data?.latestValues ?? null;

  // The drill-down selection belongs to one building; switching building drops it.
  const [selection, setSelection] = useState<{ buildingId: string; system: SensorType; sensorId: string | null } | null>(null);
  const [rangeIdx, setRangeIdx] = useState(2);
  const range = RANGES[rangeIdx];

  const refreshKey = alerts.data?.generatedAt ?? '';
  const predictions = usePredictions(selectedId, refreshKey);
  const now = useAlertsNow(alerts);
  const realWorld = useRealWorld(building?.id);
  const model = useModel(building?.id);
  const points = useMemo(() => (building ? locate(building) : []), [building]);
  const totalSqft = useMemo(() => building?.floors.reduce((s, f) => s + f.sqft, 0) ?? 0, [building]);

  if (!building) {
    return (
      <div className="flex h-full items-center justify-center">
        <div className="text-gray-500 animate-pulse">Loading dashboard...</div>
      </div>
    );
  }

  const current = selection && selection.buildingId === building.id ? selection : null;
  const selectedSystem = current?.system ?? null;
  const systemPoints = selectedSystem ? points.filter((p) => p.sensor.type === selectedSystem) : [];
  const selectedSensor = current?.sensorId ? systemPoints.find((p) => p.sensor.id === current.sensorId) ?? null : null;
  const openSystem = (t: SensorType | null) => setSelection(t ? { buildingId: building.id, system: t, sensorId: null } : null);
  const systemTypes = Object.values(SensorType);
  const silenced = silencedSensorIds(alerts.data?.sensorStatus, alerts.open);
  const typeOfSensor = new Map(points.map((p) => [p.sensor.id, p.sensor.type]));

  return (
    <div className="relative mx-auto h-full max-w-7xl overflow-y-auto p-4 md:p-6" style={{ minHeight: 0 }}>
      {/* Building identity, kept small: health and alerts come first */}
      <div className="mb-3 flex flex-wrap items-baseline gap-x-3 gap-y-0.5">
        <h1 className="text-lg font-bold text-white">{building.name}</h1>
        <p className="text-xs text-gray-500">
          {building.address} · {building.floors.length} floors · {totalSqft.toLocaleString()} sq ft · {points.length} sensors
        </p>
        <OriginLegend className="ml-auto" />
      </div>

      {/* Monitoring first: is anything wrong, where, how bad */}
      <OtherLocations className="mb-4" />
      <HealthOverview building={building} alerts={alerts} />

      {/* Problems being worked: related alarms grouped, with who is on it */}
      <OpenIncidentsBlock buildingId={building.id} refreshKey={alerts.data?.generatedAt ?? ''} now={now} />

      {/* Before anything is in alarm: points moving away from what they should read */}
      <EarlyWarnings state={predictions} now={now} className="mb-6" />

      {/* Dollars: hidden for roles without financials.view */}
      <MoneySummary buildingId={building.id} refreshKey={alerts.open.map((a) => `${a.id}${a.condition}${a.workflow}`).join()} className="mb-6" />

      {/* System cards — same convention as the structure tiles above */}
      <h2 className="mb-2 flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wider text-gray-500">
        Systems <SensorsOrigin data={alerts.data} sensorIds={points.map((p) => p.sensor.id)} />
      </h2>
      <div className="mb-6 grid grid-cols-2 gap-3 md:grid-cols-4">
        {systemTypes.map((t) => {
          const count = points.filter((p) => p.sensor.type === t).length;
          const isSelected = selectedSystem === t;
          const g = groupState(
            alerts.open.filter((a) => a.sensorType === t),
            !!alerts.data,
            undefined,
            silenced.filter((id) => typeOfSensor.get(id) === t).length,
          );
          return (
            <button
              key={t}
              type="button"
              data-testid={`system-card-${t}`}
              data-status={g.status}
              data-condition={g.status === 'unknown' ? 'unknown' : g.open === 0 ? 'normal' : g.calm ? 'cleared' : 'active'}
              aria-pressed={isSelected}
              onClick={() => openSystem(isSelected ? null : t)}
              className={`min-h-[44px] rounded-lg border p-3 text-left transition-all ${groupTileClass(g)} ${
                isSelected ? 'ring-2 ring-blue-500' : 'hover:brightness-125'
              }`}
            >
              <div className="mb-1.5 flex items-center gap-2">
                <div className="h-3 w-3 flex-shrink-0 rounded-sm" style={{ backgroundColor: SENSOR_COLORS[t] }} />
                <span className="text-xs font-medium text-gray-200">{SENSOR_LABELS[t]}</span>
                <span className="ml-auto text-xs tabular-nums text-gray-500">{count}</span>
              </div>
              <div className="flex items-start gap-1.5 text-[11px] leading-snug">
                <span className="mt-px flex-shrink-0">
                  <GroupGlyph state={g} className="h-3.5 w-3.5" />
                </span>
                <span>{g.label}</span>
              </div>
            </button>
          );
        })}
      </div>

      {/* Real conditions at and around the site, in the same tile shape */}
      {realWorld.data && <SiteConditions data={realWorld.data} />}

      {/* What the plant should be doing: the behaviour model, driven by real weather where there is any */}
      {model.data && <PlantModel model={model.data} />}

      {/* Time range for the charts below */}
      <div className="mb-4 flex items-center gap-2 overflow-x-auto scrollbar-none">
        <span className="mr-2 flex-shrink-0 text-xs text-gray-500">Chart period</span>
        {RANGES.map((r, i) => (
          <button
            key={r.label}
            type="button"
            aria-pressed={i === rangeIdx}
            onClick={() => setRangeIdx(i)}
            className={`min-h-[44px] flex-shrink-0 rounded px-3 py-2.5 text-xs font-medium transition-colors ${
              i === rangeIdx ? 'bg-blue-600 text-white' : 'border border-gray-800 bg-[#111118] text-gray-400 hover:text-white'
            }`}
          >
            {r.label}
          </button>
        ))}
      </div>

      {selectedSystem ? (
        <SensorDrillDown
          system={selectedSystem}
          points={systemPoints}
          selected={selectedSensor}
          onSelect={(id) => setSelection({ buildingId: building.id, system: selectedSystem, sensorId: id })}
          rangeMs={range.ms}
          rangeLabel={range.long}
          sensorStatus={sensorStatus}
          latestValues={latestValues}
          openAlerts={alerts.open}
          realSensorIds={alerts.data?.realSensorIds}
          realWorld={realWorld.data}
          buildingId={building.id}
          refreshKey={refreshKey}
        />
      ) : (
        <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
          {TREND_SYSTEMS.map(({ type, quantity }) => {
            const pick = representative(points, type, alerts.open);
            if (!pick) return null;
            return (
              <TrendCard
                key={type}
                quantity={quantity}
                pick={pick}
                rangeMs={range.ms}
                rangeLabel={range.long}
                alert={alerts.open.find((a) => a.sensorId === pick.located.sensor.id)}
                origin={sensorOrigin(alerts.data, pick.located.sensor.id)}
                onOpenSystem={() => openSystem(type)}
                buildingId={building.id}
                refreshKey={refreshKey}
              />
            );
          })}
        </div>
      )}
    </div>
  );
}

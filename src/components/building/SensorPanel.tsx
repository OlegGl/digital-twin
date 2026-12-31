'use client';

import { useEffect, useState } from 'react';
import Link from 'next/link';
import { Sensor, TelemetryPoint, SENSOR_COLORS, SENSOR_LABELS } from '@/types';
import type { Alert } from '@/lib/monitoring/types';
import { SeverityIcon } from '@/components/monitoring/AlertBits';
import SensorTrendChart from '@/components/monitoring/SensorTrendChart';
import type { LimitLine } from '@/components/monitoring/sensorLimits';
import { OriginIcon, type DataOrigin } from '@/components/DataOrigin';
import { SensorFreshness } from '@/components/Freshness';
import { PredictionOrigin, TrendGlyph } from '@/components/predict/EarlyWarnings';
import { useExpected } from '@/lib/predict/client';
import { predictionParts } from '@/lib/predict/text';
import { SystemRealContext } from '@/components/realworld/RealWorld';
import type { RealWorldResponse } from '@/lib/realworld/types';
import {
  SEVERITY_META,
  alertHref,
  formatClock,
  formatValue,
  isStatusUnit,
  statusClasses,
  statusLabel,
  type LiveStatus,
} from '@/components/monitoring/format';

interface Props {
  sensor: Sensor;
  onClose: () => void;
  /** Computed live status from /api/alerts; null while it is unknown. */
  status?: LiveStatus | null;
  /** The open alert on this sensor, if any. */
  alert?: Alert | null;
  /**
   * An alert on this sensor that was resolved while its fault is still present:
   * the sensor is still in alarm and the alert will be re-raised.
   */
  resolvedActiveAlert?: Alert | null;
  /** "Structure · Floor" */
  place?: string;
  /** The point's alarm limits (always drawn on the chart). */
  limits?: LimitLine[];
  /** Latest reading from the alerts poll (null = offline, undefined = unknown). */
  latestValue?: number | null;
  /** Changes on every alerts poll so the reading stays live. */
  refreshKey?: string;
  /** Whether this point's readings are real or generated test data. */
  origin?: DataOrigin;
  /** Real public data about the site, when it has loaded. */
  realWorld?: RealWorldResponse | null;
  /** The building the sensor belongs to: enables the expected line and the early warning. */
  buildingId?: string | null;
}

interface Loaded {
  sensorId: string;
  from: number;
  to: number;
  data: TelemetryPoint[];
  failed: boolean;
}

const NO_LIMITS: LimitLine[] = [];

export default function SensorPanel({
  sensor,
  onClose,
  status = null,
  alert = null,
  resolvedActiveAlert = null,
  place,
  limits = NO_LIMITS,
  latestValue,
  refreshKey = '',
  origin = 'test',
  realWorld = null,
  buildingId = null,
}: Props) {
  const [loaded, setLoaded] = useState<Loaded | null>(null);
  // Phone: the sheet opens at a peek height so the scene stays visible; it can be expanded.
  const [expanded, setExpanded] = useState(false);
  const systemColor = SENSOR_COLORS[sensor.type];

  useEffect(() => {
    let stale = false;
    // Aligned to the sample grid so points sit on round times.
    const to = Math.floor(Date.now() / 900_000) * 900_000;
    const from = to - 24 * 60 * 60 * 1000;
    fetch(
      `/api/telemetry?sensorId=${encodeURIComponent(sensor.id)}&from=${new Date(from).toISOString()}&to=${new Date(to).toISOString()}&interval=15`,
    )
      .then((r) => (r.ok ? (r.json() as Promise<TelemetryPoint[]>) : Promise.reject(new Error(String(r.status)))))
      .then((d) => {
        if (!stale) setLoaded({ sensorId: sensor.id, from, to, data: Array.isArray(d) ? d : [], failed: false });
      })
      .catch(() => {
        if (!stale) {
          setLoaded((prev) => (prev && prev.sensorId === sensor.id ? prev : { sensorId: sensor.id, from, to, data: [], failed: true }));
        }
      });
    return () => {
      stale = true;
    };
  }, [sensor.id, refreshKey]);

  const current = loaded && loaded.sensorId === sensor.id ? loaded : null;
  const expected = useExpected(buildingId, sensor.id, current?.from, current?.to, 15, refreshKey);
  // Advisory: only while the point has no alert.
  const warning = !alert && !resolvedActiveAlert && expected?.sensorId === sensor.id ? expected.prediction ?? null : null;
  const warningParts = warning ? predictionParts(warning) : null;
  const data = current?.data ?? [];
  const loading = !current;
  // Freshest source first: the alert, then the alerts poll, then the chart data.
  const currentValue: number | null =
    alert
      ? alert.currentValue
      : latestValue !== undefined
        ? latestValue
        : data.length > 0
          ? data[data.length - 1].value
          : null;
  const offline = alert ? alert.currentValue === null : latestValue === null;
  const shown = alert ?? resolvedActiveAlert;
  const sev = shown ? SEVERITY_META[shown.severity] : null;
  // The reading is coloured by status only — never by the system colour.
  const valueTone =
    status === 'alert' ? 'text-red-300' : status === 'warning' ? 'text-amber-300' : status === 'normal' ? 'text-green-300' : 'text-gray-100';

  return (
    <aside
      data-testid="sensor-panel"
      data-sensor-id={sensor.id}
      data-status={status ?? 'unknown'}
      data-expanded={expanded ? 'true' : 'false'}
      aria-label={`Sensor ${sensor.name}`}
      className={`fixed inset-x-0 bottom-0 z-30 overflow-y-auto rounded-t-xl border-t border-gray-800 bg-[#111118]/95 backdrop-blur-md transition-[max-height] sm:absolute sm:inset-x-auto sm:bottom-auto sm:right-0 sm:top-0 sm:h-full sm:max-h-none sm:w-96 sm:rounded-none sm:border-l sm:border-t-0 ${
        expanded ? 'max-h-[85vh]' : 'max-h-[42vh]'
      }`}
    >
      <button
        type="button"
        onClick={() => setExpanded((v) => !v)}
        aria-expanded={expanded}
        aria-label={expanded ? 'Shrink sensor panel' : 'Expand sensor panel'}
        className="sticky top-0 z-10 flex w-full flex-col items-center gap-0.5 bg-[#111118] py-1.5 text-[10px] text-gray-500 sm:hidden"
      >
        <span className="h-1 w-10 rounded-full bg-gray-600" aria-hidden="true" />
        {expanded ? 'Show the scene' : 'Pull up for the chart'}
      </button>

      <div className="p-4 pt-1 sm:pt-4">
        <div className="mb-2 flex items-center justify-between sm:mb-4">
          <div className="flex items-center gap-2">
            <div className="h-3 w-3 rounded-sm" style={{ backgroundColor: systemColor }} />
            <span className="text-xs font-medium uppercase tracking-wider text-gray-400">
              {SENSOR_LABELS[sensor.type]}
            </span>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close sensor panel"
            className="flex h-10 min-h-[44px] w-10 min-w-[44px] items-center justify-center rounded text-gray-400 transition-colors hover:bg-white/10 hover:text-white focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-400"
          >
            ✕
          </button>
        </div>

        <h2 className="mb-1 text-lg font-semibold text-white"><OriginIcon origin={origin} className="mr-1.5" />{sensor.name}</h2>
        <p className="mb-3 flex flex-wrap items-center gap-x-2 gap-y-1 text-sm text-gray-400 sm:mb-4">
          <span>{place ?? `Floor ${sensor.floorId.replace(/^f/, '')}`}</span>
          <span
            data-testid="sensor-panel-status"
            className={`rounded px-1.5 py-0.5 text-[11px] font-medium ${status ? statusClasses(status) : 'bg-white/5 text-gray-500'}`}
          >
            {status ? statusLabel(status) : 'Status unknown'}
          </span>
          <SensorFreshness buildingId={buildingId} sensorId={sensor.id} />
        </p>
        <SystemRealContext type={sensor.type} data={realWorld} className="mb-3" />

        {shown && sev && (
          <Link
            href={alertHref(shown.id)}
            data-testid="sensor-panel-alert"
            data-alert-id={shown.id}
            data-severity={shown.severity}
            data-workflow={shown.workflow}
            className={`mb-4 block rounded-lg border p-3 transition-colors hover:brightness-125 focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-400 ${
              shown.condition === 'active' ? `${sev.border} ${sev.bg}` : 'border-sky-500/40 bg-sky-500/10'
            }`}
          >
            <span className={`flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wide ${sev.text}`}>
              <SeverityIcon severity={shown.severity} className="h-4 w-4" />
              {sev.label} alert ·{' '}
              {alert
                ? alert.condition === 'active'
                  ? 'Active'
                  : 'Returned to normal — awaiting resolve'
                : 'Resolved while active'}
            </span>
            <span className="mt-1 block text-sm font-medium leading-snug text-white">{shown.title}</span>
            {!alert && (
              <span className="mt-1 block text-xs font-medium leading-snug text-amber-200">
                Resolved while active — re-raises at {shown.reraiseAt ? formatClock(shown.reraiseAt) : 'the next check'} if the fault persists.
              </span>
            )}
            <span className="mt-0.5 block text-xs leading-snug text-gray-300">{shown.summary}</span>
            <span className="mt-2 block text-xs font-medium text-blue-300">Open alert — evidence, runbook and actions →</span>
          </Link>
        )}

        {warning && warningParts && (
          <div
            data-testid="sensor-panel-early-warning"
            data-kind={warning.kind}
            className="mb-4 rounded-lg border border-sky-500/30 bg-sky-500/[0.06] p-3"
          >
            <div className="flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wide text-sky-200">
              <TrendGlyph kind={warning.kind} />
              Early warning · advisory
              <PredictionOrigin prediction={warning} className="ml-auto" />
            </div>
            <p className="mt-1 text-sm font-medium leading-snug text-white">
              {sensor.name} {warningParts.what}
            </p>
            <p className="mt-0.5 text-xs leading-snug text-gray-300">
              {warningParts.values} — <span className="font-medium text-sky-100">{warningParts.outlook}</span>
            </p>
            <p className="mt-1 text-[11px] leading-snug text-gray-500">
              {warning.confidence[0].toUpperCase() + warning.confidence.slice(1)} confidence: {warning.reason.charAt(0).toLowerCase() + warning.reason.slice(1)}. No alert has been raised.
            </p>
          </div>
        )}

        <div className="mb-4 rounded-lg border border-gray-800 bg-[#0a0a14] p-4">
          <div className="mb-1 text-xs text-gray-500">Current reading</div>
          <div className={`text-3xl font-bold tabular-nums ${valueTone}`}>
            {currentValue === null ? (
              <span className="text-gray-400">{offline ? 'No data' : loading ? '--' : 'No data'}</span>
            ) : isStatusUnit(sensor.unit) ? (
              formatValue(currentValue, sensor.unit)
            ) : (
              <>
                {currentValue.toFixed(1)}
                <span className="ml-1 text-sm text-gray-500">{sensor.unit}</span>
              </>
            )}
          </div>
          <div className="mt-1 text-xs text-gray-500">
            {shown?.threshold
              ? // The limit the open alert is judged by comes first.
                [shown.threshold.label, ...limits.map((l) => l.label).filter((l) => l !== shown.threshold?.label)].join(' · ')
              : limits.length > 0
                ? limits.map((l) => l.label).join(' · ')
              : isStatusUnit(sensor.unit)
                ? 'Alarms on any trip'
                : `Instrument range ${sensor.min} – ${formatValue(sensor.max, sensor.unit)}`}
          </div>
        </div>

        <div className="mb-2">
          <div className="mb-2 text-xs uppercase tracking-wider text-gray-500">
            Last 24 hours{isStatusUnit(sensor.unit) ? '' : ` (${sensor.unit})`}
          </div>
          {loading ? (
            <div className="flex h-48 items-center justify-center text-sm text-gray-600">Loading telemetry...</div>
          ) : current?.failed ? (
            <div className="flex h-48 items-center justify-center text-sm text-orange-300">Telemetry unavailable</div>
          ) : data.length === 0 ? (
            <div className="flex h-48 items-center justify-center text-sm text-gray-500">No samples in the last 24 hours</div>
          ) : (
            <div className="h-56">
              <SensorTrendChart
                data={data}
                unit={sensor.unit}
                name={sensor.name}
                color="#38bdf8"
                limits={limits}
                from={current?.from}
                to={current?.to}
                compact
                expected={expected}
              />
            </div>
          )}
        </div>
      </div>
    </aside>
  );
}

'use client';

import { useEffect, useState } from 'react';
import Link from 'next/link';
import { Sensor, TelemetryPoint, SENSOR_COLORS, SENSOR_LABELS } from '@/types';
import type { Alert } from '@/lib/monitoring/types';
import { SeverityIcon } from '@/components/monitoring/AlertBits';
import {
  SEVERITY_META,
  alertHref,
  formatValue,
  statusClasses,
  statusLabel,
  type LiveStatus,
} from '@/components/monitoring/format';
import {
  LineChart,
  Line,
  XAxis,
  YAxis,
  CartesianGrid,
  Tooltip,
  ReferenceLine,
  ResponsiveContainer,
} from 'recharts';

interface Props {
  sensor: Sensor;
  onClose: () => void;
  /** Computed live status from /api/alerts; null while it is unknown. */
  status?: LiveStatus | null;
  /** The open alert on this sensor, if any. */
  alert?: Alert | null;
  /** "Structure · Floor" */
  place?: string;
  /** Changes on every alerts poll so the reading stays live. */
  refreshKey?: string;
}

interface Loaded {
  sensorId: string;
  data: TelemetryPoint[];
  failed: boolean;
}

export default function SensorPanel({ sensor, onClose, status = null, alert = null, place, refreshKey = '' }: Props) {
  const [loaded, setLoaded] = useState<Loaded | null>(null);
  const color = SENSOR_COLORS[sensor.type];

  useEffect(() => {
    let stale = false;
    const to = new Date().toISOString();
    const from = new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString();
    fetch(`/api/telemetry?sensorId=${encodeURIComponent(sensor.id)}&from=${from}&to=${to}&interval=30`)
      .then((r) => (r.ok ? (r.json() as Promise<TelemetryPoint[]>) : Promise.reject(new Error(String(r.status)))))
      .then((d) => {
        if (!stale) setLoaded({ sensorId: sensor.id, data: Array.isArray(d) ? d : [], failed: false });
      })
      .catch(() => {
        if (!stale) setLoaded((prev) => (prev && prev.sensorId === sensor.id ? prev : { sensorId: sensor.id, data: [], failed: true }));
      });
    return () => {
      stale = true;
    };
  }, [sensor.id, refreshKey]);

  const current = loaded && loaded.sensorId === sensor.id ? loaded : null;
  const data = current?.data ?? [];
  const loading = !current;
  // The alert carries the freshest reading (and knows when the point is offline).
  const currentValue: number | null = alert ? alert.currentValue : data.length > 0 ? data[data.length - 1].value : null;
  const limit = alert?.threshold?.value ?? alert?.prediction?.threshold;
  const sev = alert ? SEVERITY_META[alert.severity] : null;
  const valueColor = status === 'alert' ? '#fca5a5' : status === 'warning' ? '#fcd34d' : color;

  return (
    <aside
      data-testid="sensor-panel"
      data-sensor-id={sensor.id}
      data-status={status ?? 'unknown'}
      aria-label={`Sensor ${sensor.name}`}
      className="fixed inset-x-0 bottom-0 z-30 max-h-[70vh] overflow-y-auto rounded-t-xl border-t border-gray-800 bg-[#111118]/95 backdrop-blur-md sm:absolute sm:inset-x-auto sm:bottom-auto sm:right-0 sm:top-0 sm:h-full sm:max-h-none sm:w-96 sm:rounded-none sm:border-l sm:border-t-0"
    >
      <div className="flex justify-center py-2 sm:hidden" aria-hidden="true">
        <div className="h-1 w-10 rounded-full bg-gray-600" />
      </div>

      <div className="p-4 pt-1 sm:pt-4">
        <div className="mb-4 flex items-center justify-between">
          <div className="flex items-center gap-2">
            <div className="h-3 w-3 rounded-sm" style={{ backgroundColor: color }} />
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

        <h2 className="mb-1 text-lg font-semibold text-white">{sensor.name}</h2>
        <p className="mb-4 flex flex-wrap items-center gap-x-2 gap-y-1 text-sm text-gray-500">
          <span>{place ?? `Floor ${sensor.floorId.replace(/^f/, '')}`}</span>
          <span
            data-testid="sensor-panel-status"
            className={`rounded px-1.5 py-0.5 text-[11px] font-medium ${status ? statusClasses(status) : 'bg-white/5 text-gray-500'}`}
          >
            {status ? statusLabel(status) : 'Status unknown'}
          </span>
        </p>

        {alert && sev && (
          <Link
            href={alertHref(alert.id)}
            data-testid="sensor-panel-alert"
            data-alert-id={alert.id}
            data-severity={alert.severity}
            className={`mb-4 block rounded-lg border p-3 transition-colors hover:brightness-125 focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-400 ${sev.border} ${sev.bg}`}
          >
            <span className={`flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wide ${sev.text}`}>
              <SeverityIcon severity={alert.severity} className="h-4 w-4" />
              {sev.label} alert · {alert.condition === 'active' ? 'Active' : 'Returned to normal'}
            </span>
            <span className="mt-1 block text-sm font-medium leading-snug text-white">{alert.title}</span>
            <span className="mt-0.5 block text-xs leading-snug text-gray-300">{alert.summary}</span>
            <span className="mt-2 block text-xs font-medium text-blue-300">Open alert — evidence, runbook and actions →</span>
          </Link>
        )}

        <div className="mb-4 rounded-lg border border-gray-800 bg-[#0a0a14] p-4">
          <div className="mb-1 text-xs text-gray-500">Current reading</div>
          <div className="text-3xl font-bold tabular-nums" style={{ color: valueColor }}>
            {currentValue === null ? (
              <span className="text-gray-500">{loading ? '--' : 'No data'}</span>
            ) : sensor.unit === 'status' ? (
              formatValue(currentValue, sensor.unit)
            ) : (
              <>
                {currentValue.toFixed(1)}
                <span className="ml-1 text-sm text-gray-500">{sensor.unit}</span>
              </>
            )}
          </div>
          <div className="mt-1 text-xs text-gray-600">
            Range: {sensor.min} – {sensor.max} {sensor.unit}
            {alert?.threshold ? ` · ${alert.threshold.label}` : ''}
          </div>
        </div>

        <div className="mb-2">
          <div className="mb-2 text-xs uppercase tracking-wider text-gray-500">Last 24 hours</div>
          {loading ? (
            <div className="flex h-48 items-center justify-center text-sm text-gray-600">Loading telemetry...</div>
          ) : current?.failed ? (
            <div className="flex h-48 items-center justify-center text-sm text-orange-300">Telemetry unavailable</div>
          ) : (
            <div className="h-48">
              <ResponsiveContainer width="100%" height="100%">
                <LineChart data={data}>
                  <CartesianGrid strokeDasharray="3 3" stroke="#1a1a2e" />
                  <XAxis
                    dataKey="timestamp"
                    tickFormatter={(v) => {
                      const d = new Date(v);
                      return `${d.getHours()}:${d.getMinutes().toString().padStart(2, '0')}`;
                    }}
                    stroke="#333"
                    tick={{ fontSize: 10, fill: '#555' }}
                    interval="preserveStartEnd"
                  />
                  <YAxis
                    stroke="#333"
                    tick={{ fontSize: 10, fill: '#555' }}
                    width={40}
                    domain={
                      limit === undefined
                        ? ['auto', 'auto']
                        : [
                            (dataMin: number) => Math.floor(Math.min(dataMin, limit) - 1),
                            (dataMax: number) => Math.ceil(Math.max(dataMax, limit) + 1),
                          ]
                    }
                  />
                  <Tooltip
                    contentStyle={{
                      backgroundColor: '#111118',
                      border: '1px solid #333',
                      borderRadius: 8,
                      fontSize: 12,
                    }}
                    labelFormatter={(v) => new Date(v as string).toLocaleTimeString()}
                    formatter={(val) => [formatValue(Number(val), sensor.unit), sensor.name]}
                  />
                  {limit !== undefined && sev && (
                    <ReferenceLine y={limit} stroke={sev.hex} strokeDasharray="6 4" label={{ value: 'Limit', position: 'insideTopRight', fill: sev.hex, fontSize: 10 }} />
                  )}
                  <Line
                    type="monotone"
                    dataKey="value"
                    stroke={color}
                    strokeWidth={2}
                    dot={false}
                    activeDot={{ r: 4, fill: color }}
                    isAnimationActive={false}
                  />
                </LineChart>
              </ResponsiveContainer>
            </div>
          )}
        </div>
      </div>
    </aside>
  );
}

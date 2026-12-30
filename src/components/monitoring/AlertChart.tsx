'use client';

import { useEffect, useMemo, useState } from 'react';
import {
  CartesianGrid,
  ComposedChart,
  Line,
  ReferenceArea,
  ReferenceLine,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import type { Alert } from '@/lib/monitoring/types';
import type { TelemetryPoint } from '@/types';
import { SEVERITY_META, formatClock, formatValue } from './format';

const STEP_MIN = 5;
const GAP_MS = STEP_MIN * 60_000 * 2.5;

interface Point {
  t: number;
  value: number | null;
  projected?: number | null;
}

interface Loaded {
  key: string;
  from: number;
  to: number;
  points: Point[];
  error: string | null;
}

export function chartWindowHours(alert: Pick<Alert, 'faultType'>): number {
  // A slow drift only shows over a day; everything else is judged over a shift's last hours.
  return alert.faultType === 'chiller-degradation' ? 24 : 6;
}

/** Insert a null wherever samples are missing so the line breaks instead of bridging the gap. */
function withGaps(rows: TelemetryPoint[]): Point[] {
  const out: Point[] = [];
  let prev: number | null = null;
  for (const r of rows) {
    const t = Date.parse(r.timestamp);
    const value = Number(r.value);
    if (Number.isNaN(t) || Number.isNaN(value)) continue;
    if (prev !== null && t - prev > GAP_MS) out.push({ t: prev + 1, value: null });
    out.push({ t, value });
    prev = t;
  }
  return out;
}

/** A y axis that contains every value (readings and limit) and lands on round ticks. */
function niceAxis(values: number[], unit: string): { domain: [number, number]; ticks: number[] } {
  if (unit === 'status') return { domain: [0, 1.2], ticks: [0, 1] };
  if (values.length === 0) return { domain: [0, 1], ticks: [0, 1] };
  let lo = Math.min(...values);
  let hi = Math.max(...values);
  if (hi - lo < 1e-6) {
    lo -= 1;
    hi += 1;
  }
  const pad = (hi - lo) * 0.08;
  lo -= pad;
  hi += pad;
  const rough = (hi - lo) / 5;
  const mag = 10 ** Math.floor(Math.log10(rough));
  const step = [1, 2, 2.5, 5, 10].map((m) => m * mag).find((v) => v >= rough) ?? 10 * mag;
  const start = Math.floor(lo / step) * step;
  const end = Math.ceil(hi / step) * step;
  const ticks: number[] = [];
  for (let v = start; v <= end + step / 2; v += step) ticks.push(Math.round(v * 1000) / 1000);
  return { domain: [ticks[0], ticks[ticks.length - 1]], ticks };
}

interface Props {
  alert: Alert;
  /** Changes on every alerts poll, so the chart follows the live telemetry. */
  refreshKey: string;
}

export default function AlertChart({ alert, refreshKey }: Props) {
  const hours = chartWindowHours(alert);
  const [loaded, setLoaded] = useState<Loaded | null>(null);
  const key = `${alert.id}|${hours}`;

  useEffect(() => {
    let stale = false;
    const to = Date.now();
    const from = to - hours * 3_600_000;
    const url =
      `/api/telemetry?sensorId=${encodeURIComponent(alert.sensorId)}` +
      `&from=${encodeURIComponent(new Date(from).toISOString())}` +
      `&to=${encodeURIComponent(new Date(to).toISOString())}&interval=${STEP_MIN}`;
    fetch(url, { cache: 'no-store' })
      .then((r) => {
        if (!r.ok) throw new Error(`Telemetry service answered ${r.status}`);
        return r.json() as Promise<TelemetryPoint[]>;
      })
      .then((rows) => {
        if (stale) return;
        setLoaded({ key, from, to, points: withGaps(Array.isArray(rows) ? rows : []), error: null });
      })
      .catch((err: unknown) => {
        if (stale) return;
        // Keep the previous curve for this alert if a refresh fails.
        setLoaded((prev) =>
          prev && prev.key === key
            ? prev
            : { key, from, to, points: [], error: err instanceof Error ? err.message : 'Request failed' },
        );
      });
    return () => {
      stale = true;
    };
  }, [alert.sensorId, hours, key, refreshKey]);

  const current = loaded && loaded.key === key ? loaded : null;
  const limit = alert.threshold?.value ?? alert.prediction?.threshold;
  const limitLabel = alert.threshold?.label ?? (alert.prediction ? `Limit ${formatValue(alert.prediction.threshold, alert.unit)}` : '');
  const startedAt = Date.parse(alert.startedAt);
  const clearedAt = alert.clearedAt ? Date.parse(alert.clearedAt) : null;
  const sev = SEVERITY_META[alert.severity];

  const model = useMemo(() => {
    if (!current) return null;
    const { from, to } = current;
    const points: Point[] = current.points.map((p) => ({ ...p }));
    const real = points.filter((p) => p.value !== null) as Array<Point & { value: number }>;
    let end = to;

    // Draw the projection to the predicted breach when it is close enough to show.
    const breachAt = alert.prediction ? Date.parse(alert.prediction.breachAt) : NaN;
    const last = real[real.length - 1];
    let projection = false;
    if (
      alert.prediction &&
      alert.condition === 'active' &&
      last &&
      !Number.isNaN(breachAt) &&
      breachAt > last.t &&
      breachAt - to <= (to - from)
    ) {
      projection = true;
      const idx = points.lastIndexOf(last);
      points[idx] = { ...last, projected: last.value };
      points.push({ t: breachAt, value: null, projected: alert.prediction.threshold });
      end = breachAt + (breachAt - from) * 0.04;
    }

    const yValues = real.map((p) => p.value);
    if (limit !== undefined) yValues.push(limit);
    const yAxis = niceAxis(yValues, alert.unit);

    const span = end - from;
    const stepH = span > 30 * 3_600_000 ? 6 : span > 14 * 3_600_000 ? 4 : span > 7 * 3_600_000 ? 2 : 1;
    const ticks: number[] = [];
    const first = new Date(from);
    first.setMinutes(0, 0, 0);
    for (let t = first.getTime(); t <= end; t += 3_600_000) {
      if (t >= from && new Date(t).getHours() % stepH === 0) ticks.push(t);
    }

    return { from, to, end, points, hasData: real.length > 0, yAxis, ticks, projection, breachAt };
  }, [current, alert.prediction, alert.condition, alert.unit, limit]);

  const faultFrom = model ? Math.max(startedAt, model.from) : startedAt;
  const faultTo = model ? Math.min(clearedAt ?? model.to, model.end) : startedAt;

  return (
    <div data-testid="alert-chart" data-window-hours={hours} data-loaded={current ? 'true' : 'false'}>
      <div className="mb-2 flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
        <h3 className="text-xs font-semibold uppercase tracking-wider text-gray-400">
          {alert.sensorName} — last {hours} h
        </h3>
        <ul className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] text-gray-400">
          <li className="flex items-center gap-1.5">
            <span className="inline-block h-0.5 w-4 bg-sky-400" aria-hidden="true" /> Reading ({alert.unit})
          </li>
          {limit !== undefined && (
            <li className="flex items-center gap-1.5">
              <span className="inline-block h-0 w-4 border-t-2 border-dashed" style={{ borderColor: sev.hex }} aria-hidden="true" />
              {limitLabel}
            </li>
          )}
          <li className="flex items-center gap-1.5">
            <span className="inline-block h-3 w-3 rounded-sm bg-red-500/25 ring-1 ring-red-500/50" aria-hidden="true" /> Fault period
          </li>
          {model?.projection && (
            <li className="flex items-center gap-1.5">
              <span className="inline-block h-0 w-4 border-t-2 border-dotted border-sky-300" aria-hidden="true" /> Projected
            </li>
          )}
        </ul>
      </div>

      <div className="h-64 w-full" role="img" aria-label={`Chart of ${alert.sensorName} over the last ${hours} hours with the alarm limit and the fault period`}>
        {!model ? (
          <div className="flex h-full items-center justify-center text-sm text-gray-500 animate-pulse">Loading telemetry…</div>
        ) : current?.error ? (
          <div className="flex h-full items-center justify-center text-sm text-orange-300">
            Telemetry unavailable ({current.error})
          </div>
        ) : (
          <ResponsiveContainer width="100%" height="100%">
            <ComposedChart data={model.points} margin={{ top: 18, right: 12, bottom: 0, left: 0 }}>
              <CartesianGrid strokeDasharray="3 3" stroke="#1f1f33" />
              <XAxis
                dataKey="t"
                type="number"
                scale="time"
                domain={[model.from, model.end]}
                ticks={model.ticks}
                tickFormatter={(v) => formatClock(Number(v))}
                stroke="#3a3a4a"
                tick={{ fontSize: 10, fill: '#8a8a9a' }}
                allowDataOverflow
              />
              <YAxis
                domain={model.yAxis.domain}
                ticks={model.yAxis.ticks}
                allowDataOverflow={false}
                stroke="#3a3a4a"
                tick={{ fontSize: 10, fill: '#8a8a9a' }}
                width={44}
                tickFormatter={(v) =>
                  alert.unit === 'status' ? (Number(v) >= 1 ? 'Alarm' : 'Normal') : String(Math.round(Number(v) * 100) / 100)
                }
              />
              <Tooltip
                contentStyle={{ backgroundColor: '#111118', border: '1px solid #333', borderRadius: 8, fontSize: 12 }}
                labelFormatter={(v) => new Date(Number(v)).toLocaleString([], { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' })}
                formatter={(val, name) => [formatValue(Number(val), alert.unit), name === 'projected' ? 'Projected' : alert.sensorName]}
              />
              {faultTo > faultFrom && (
                <ReferenceArea
                  x1={faultFrom}
                  x2={faultTo}
                  fill="#ef4444"
                  fillOpacity={0.12}
                  stroke="none"
                  ifOverflow="hidden"
                />
              )}
              {model.projection && (
                <ReferenceArea x1={model.to} x2={model.end} fill="#ffffff" fillOpacity={0.03} stroke="none" ifOverflow="hidden" />
              )}
              {limit !== undefined && (
                <ReferenceLine
                  y={limit}
                  stroke={sev.hex}
                  strokeDasharray="6 4"
                  strokeWidth={1.5}
                  label={{ value: limitLabel, position: 'insideTopLeft', fill: sev.hex, fontSize: 10 }}
                />
              )}
              {startedAt >= model.from && (
                <ReferenceLine
                  x={startedAt}
                  stroke="#f87171"
                  strokeWidth={1.5}
                  label={{
                    value: `Fault start ${formatClock(startedAt)}`,
                    position: 'top',
                    fill: '#fca5a5',
                    fontSize: 10,
                    // Keep the caption inside the plot when the fault began close to "now".
                    textAnchor: (startedAt - model.from) / (model.end - model.from) > 0.82 ? 'end' : 'middle',
                  }}
                />
              )}
              {clearedAt !== null && clearedAt >= model.from && (
                <ReferenceLine
                  x={clearedAt}
                  stroke="#4ade80"
                  strokeWidth={1.5}
                  label={{
                    value: `Normal ${formatClock(clearedAt)}`,
                    position: (clearedAt - model.from) / (model.end - model.from) > 0.8 ? 'insideBottomRight' : 'insideBottomLeft',
                    fill: '#86efac',
                    fontSize: 10,
                  }}
                />
              )}
              {model.projection && (
                <ReferenceLine x={model.to} stroke="#6b7280" strokeDasharray="2 3" label={{ value: 'Now', position: 'insideBottomLeft', fill: '#9ca3af', fontSize: 10 }} />
              )}
              <Line
                type="linear"
                dataKey="value"
                stroke="#38bdf8"
                strokeWidth={2}
                dot={false}
                activeDot={{ r: 4 }}
                connectNulls={false}
                isAnimationActive={false}
                name="value"
              />
              {model.projection && (
                <Line
                  type="linear"
                  dataKey="projected"
                  stroke="#7dd3fc"
                  strokeWidth={2}
                  strokeDasharray="2 4"
                  dot={{ r: 3, fill: '#7dd3fc' }}
                  connectNulls
                  isAnimationActive={false}
                  name="projected"
                />
              )}
            </ComposedChart>
          </ResponsiveContainer>
        )}
      </div>

      {model && !current?.error && (
        <p className="mt-1 text-[11px] text-gray-500">
          {!model.hasData
            ? 'No samples were received from this point in the window.'
            : startedAt < model.from
              ? `The fault began before this window (${new Date(startedAt).toLocaleString([], { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' })}).`
              : alert.currentValue === null
                ? 'The line stops where the point stopped reporting.'
                : '5-minute samples. The axis is scaled to show both the readings and the limit.'}
        </p>
      )}
    </div>
  );
}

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
import {
  SEVERITY_META,
  formatAxisTime,
  formatAxisValue,
  formatClock,
  formatDateTime,
  formatFullTime,
  formatValue,
  isStatusUnit,
  niceAxis,
  timeTicks,
} from './format';

const STEP_MIN = 5;
const GAP_MS = STEP_MIN * 60_000 * 2.5;
const DAY_MS = 86_400_000;

interface Sample {
  t: number;
  value: number;
}

interface Row {
  t: number;
  value?: number | null;
  yesterday?: number | null;
  projected?: number | null;
}

interface Loaded {
  key: string;
  from: number;
  to: number;
  samples: Sample[];
  /** The same sensor 24 h earlier, shifted onto today's clock (baseline alerts only). */
  yesterday: Sample[];
  error: string | null;
}

export function chartWindowHours(alert: Pick<Alert, 'faultType'>): number {
  // A slow drift only shows over a day; everything else is judged over a shift's last hours.
  return alert.faultType === 'chiller-degradation' ? 24 : 6;
}

function toSamples(rows: unknown, shift = 0): Sample[] {
  if (!Array.isArray(rows)) return [];
  const out: Sample[] = [];
  for (const r of rows as TelemetryPoint[]) {
    const t = Date.parse(r.timestamp);
    const value = Number(r.value);
    if (!Number.isNaN(t) && !Number.isNaN(value)) out.push({ t: t + shift, value });
  }
  return out.sort((a, b) => a.t - b.t);
}

async function fetchSeries(sensorId: string, from: number, to: number): Promise<unknown> {
  const url =
    `/api/telemetry?sensorId=${encodeURIComponent(sensorId)}` +
    `&from=${encodeURIComponent(new Date(from).toISOString())}` +
    `&to=${encodeURIComponent(new Date(to).toISOString())}&interval=${STEP_MIN}`;
  const r = await fetch(url, { cache: 'no-store' });
  if (!r.ok) throw new Error(`Telemetry service answered ${r.status}`);
  return r.json();
}

interface Props {
  alert: Alert;
  /** Changes on every alerts poll, so the chart follows the live telemetry. */
  refreshKey: string;
}

export default function AlertChart({ alert, refreshKey }: Props) {
  const hours = chartWindowHours(alert);
  const kind = alert.threshold?.kind ?? 'limit';
  const wantYesterday = kind === 'baseline';
  const [loaded, setLoaded] = useState<Loaded | null>(null);
  const key = `${alert.id}|${hours}|${kind}`;

  useEffect(() => {
    let stale = false;
    // Aligned to the 5-minute sample grid: samples (and the tooltip) sit on the
    // times the engine evaluated, and a step rises exactly at the fault-start line.
    const grid = STEP_MIN * 60_000;
    const to = Math.floor(Date.now() / grid) * grid;
    const from = to - hours * 3_600_000;
    Promise.all([
      fetchSeries(alert.sensorId, from, to),
      // The baseline is "the same time yesterday": show that trace, not a flat line.
      wantYesterday ? fetchSeries(alert.sensorId, from - DAY_MS, to - DAY_MS).catch(() => []) : Promise.resolve([]),
    ])
      .then(([rows, prev]) => {
        if (stale) return;
        setLoaded({ key, from, to, samples: toSamples(rows), yesterday: toSamples(prev, DAY_MS), error: null });
      })
      .catch((err: unknown) => {
        if (stale) return;
        // Keep the previous curve for this alert if a refresh fails.
        setLoaded((prev) =>
          prev && prev.key === key
            ? prev
            : { key, from, to, samples: [], yesterday: [], error: err instanceof Error ? err.message : 'Request failed' },
        );
      });
    return () => {
      stale = true;
    };
  }, [alert.sensorId, hours, key, refreshKey, wantYesterday]);

  const current = loaded && loaded.key === key ? loaded : null;
  const status = isStatusUnit(alert.unit);
  // A fixed limit is drawn as a line; a baseline is drawn as yesterday's trace; "stuck" has no level.
  const limit =
    kind === 'limit' && !status ? alert.threshold?.value ?? alert.prediction?.threshold : undefined;
  const limitLabel =
    alert.threshold && kind === 'limit'
      ? alert.threshold.label
      : alert.prediction
        ? `Limit ${formatValue(alert.prediction.threshold, alert.unit)}`
        : '';
  const startedAt = Date.parse(alert.startedAt);
  const onsetAt = alert.onsetAt ? Date.parse(alert.onsetAt) : NaN;
  // Predictive alerts: the drift began before the rule fired — shade from there.
  const shadeFrom = !Number.isNaN(onsetAt) && onsetAt < startedAt ? onsetAt : startedAt;
  const drift = shadeFrom < startedAt;
  const clearedAt = alert.clearedAt ? Date.parse(alert.clearedAt) : null;
  const sev = SEVERITY_META[alert.severity];

  const model = useMemo(() => {
    if (!current) return null;
    const { from, to } = current;
    // One row per minute bucket so today's and yesterday's samples share rows.
    const rows = new Map<number, Row>();
    const bucket = (t: number) => Math.round(t / 60_000) * 60_000;
    let prev: number | null = null;
    for (const s of current.samples) {
      if (prev !== null && s.t - prev > GAP_MS) rows.set(bucket(prev) + 1, { t: bucket(prev) + 1, value: null });
      rows.set(bucket(s.t), { t: bucket(s.t), value: s.value });
      prev = s.t;
    }
    const hasYesterday = current.yesterday.length > 1;
    for (const s of current.yesterday) {
      if (s.t < from || s.t > to) continue;
      const b = bucket(s.t);
      rows.set(b, { ...(rows.get(b) ?? { t: b }), yesterday: s.value });
    }

    const last = current.samples[current.samples.length - 1];
    let end = to;
    let projection = false;
    const breachAt = alert.prediction ? Date.parse(alert.prediction.breachAt) : NaN;
    if (
      alert.prediction &&
      alert.condition === 'active' &&
      last &&
      !Number.isNaN(breachAt) &&
      breachAt > last.t &&
      breachAt - to <= to - from
    ) {
      projection = true;
      const b = bucket(last.t);
      rows.set(b, { ...(rows.get(b) ?? { t: b }), projected: last.value });
      rows.set(bucket(breachAt), { t: bucket(breachAt), projected: alert.prediction.threshold });
      end = breachAt + (breachAt - from) * 0.04;
    }

    const yValues = current.samples.map((s) => s.value);
    if (limit !== undefined) yValues.push(limit);
    if (hasYesterday) for (const s of current.yesterday) if (s.t >= from && s.t <= to) yValues.push(s.value);
    if (projection && alert.prediction) yValues.push(alert.prediction.threshold);

    return {
      from,
      to,
      end,
      points: [...rows.values()].sort((a, b) => a.t - b.t),
      hasData: current.samples.length > 0,
      hasYesterday,
      yAxis: niceAxis(yValues, alert.unit),
      ticks: timeTicks(from, end, 7),
      projection,
    };
  }, [current, alert.prediction, alert.condition, alert.unit, limit]);

  const faultFrom = model ? Math.max(shadeFrom, model.from) : shadeFrom;
  const faultTo = model ? Math.min(clearedAt ?? model.to, model.end) : shadeFrom;
  const span = model ? model.end - model.from : hours * 3_600_000;
  const nearRight = (t: number) => (model ? (t - model.from) / (model.end - model.from) > 0.8 : false);
  const startCaption = drift
    ? `Drift began ≈ ${formatClock(shadeFrom)}`
    : clearedAt !== null
      ? `Fault ${formatClock(startedAt)} – ${formatClock(clearedAt)}`
      : `Fault start ${formatClock(startedAt)}`;

  return (
    <div data-testid="alert-chart" data-window-hours={hours} data-kind={kind} data-loaded={current ? 'true' : 'false'}>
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
          {model?.hasYesterday && (
            <li className="flex items-center gap-1.5">
              <span className="inline-block h-0 w-4 border-t-2 border-dashed border-gray-400" aria-hidden="true" /> Same time yesterday
            </li>
          )}
          <li className="flex items-center gap-1.5">
            <span className="inline-block h-3 w-3 rounded-sm bg-red-500/25 ring-1 ring-red-500/50" aria-hidden="true" />
            {drift ? 'Drift / fault period' : 'Fault period'}
          </li>
          {clearedAt !== null && (
            <li className="flex items-center gap-1.5">
              <span className="inline-block h-3 w-0.5 bg-green-400" aria-hidden="true" /> Returned to normal
            </li>
          )}
          {model?.projection && (
            <li className="flex items-center gap-1.5">
              <span className="inline-block h-0 w-4 border-t-2 border-dotted border-sky-300" aria-hidden="true" /> Projected
            </li>
          )}
        </ul>
      </div>

      <div className="h-64 w-full" role="img" aria-label={`Chart of ${alert.sensorName} over the last ${hours} hours with the fault period marked`}>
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
                tickFormatter={(v) => formatAxisTime(Number(v), span)}
                stroke="#3a3a4a"
                tick={{ fontSize: 10, fill: '#8a8a9a' }}
                allowDataOverflow
              />
              <YAxis
                domain={model.yAxis.domain}
                ticks={model.yAxis.ticks}
                stroke="#3a3a4a"
                tick={{ fontSize: 10, fill: '#8a8a9a' }}
                width={46}
                tickFormatter={(v) => formatAxisValue(Number(v), alert.unit)}
              />
              <Tooltip
                contentStyle={{ backgroundColor: '#111118', border: '1px solid #333', borderRadius: 8, fontSize: 12 }}
                labelFormatter={(v) => formatFullTime(Number(v))}
                formatter={(val, name) => [
                  formatValue(Number(val), alert.unit),
                  name === 'projected' ? 'Projected' : name === 'yesterday' ? 'Same time yesterday' : alert.sensorName,
                ]}
              />
              {faultTo > faultFrom && (
                <ReferenceArea x1={faultFrom} x2={faultTo} fill="#ef4444" fillOpacity={0.12} stroke="none" ifOverflow="hidden" />
              )}
              {model.projection && (
                <ReferenceArea x1={model.to} x2={model.end} fill="#ffffff" fillOpacity={0.03} stroke="none" ifOverflow="hidden" />
              )}
              {limit !== undefined && (
                <ReferenceLine y={limit} stroke={sev.hex} strokeDasharray="6 4" strokeWidth={1.5} />
              )}
              {shadeFrom >= model.from && (
                <ReferenceLine
                  x={shadeFrom}
                  stroke="#f87171"
                  strokeWidth={1.5}
                  label={{
                    value: startCaption,
                    position: 'top',
                    fill: '#fca5a5',
                    fontSize: 10,
                    // Keep the caption inside the plot when the fault began close to the edge.
                    textAnchor: nearRight(shadeFrom) ? 'end' : 'middle',
                  }}
                />
              )}
              {drift && startedAt >= model.from && (
                <ReferenceLine x={startedAt} stroke="#f87171" strokeOpacity={0.6} strokeDasharray="3 3" />
              )}
              {clearedAt !== null && clearedAt >= model.from && (
                <ReferenceLine x={clearedAt} stroke="#4ade80" strokeWidth={1.5} />
              )}
              {model.projection && (
                <ReferenceLine x={model.to} stroke="#6b7280" strokeDasharray="2 3" label={{ value: 'Now', position: 'insideBottomLeft', fill: '#9ca3af', fontSize: 10 }} />
              )}
              {model.hasYesterday && (
                <Line
                  type="linear"
                  dataKey="yesterday"
                  stroke="#9ca3af"
                  strokeWidth={1.5}
                  strokeDasharray="5 4"
                  dot={false}
                  activeDot={false}
                  connectNulls
                  isAnimationActive={false}
                  name="yesterday"
                />
              )}
              <Line
                type={status ? 'stepAfter' : 'linear'}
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
            : shadeFrom < model.from
              ? `The fault began before this window (${formatDateTime(shadeFrom)}).`
              : alert.currentValue === null
                ? 'The line stops where the point stopped reporting.'
                : drift
                  ? `Dotted line: the rule fired at ${formatClock(startedAt)}. 5-minute samples.`
                  : kind === 'baseline'
                    ? 'The reading is judged against the same time yesterday (dashed). 5-minute samples.'
                    : kind === 'stuck'
                      ? clearedAt !== null
                        ? 'The reading was stuck during the shaded period and is changing again. 5-minute samples.'
                        : 'The reading has stopped changing — there is no limit to cross. 5-minute samples.'
                      : status
                        ? 'Binary point: Normal or Alarm. 5-minute samples.'
                        : '5-minute samples. The axis is scaled to show both the readings and the limit.'}
        </p>
      )}
    </div>
  );
}

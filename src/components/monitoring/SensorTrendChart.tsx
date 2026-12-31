'use client';

import { useMemo } from 'react';
import {
  Area,
  CartesianGrid,
  ComposedChart,
  Line,
  ReferenceLine,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import type { TelemetryPoint } from '@/types';
import {
  formatAxisTime,
  formatAxisValue,
  formatFullTime,
  formatValue,
  isStatusUnit,
  niceAxis,
  timeTicks,
} from './format';
import type { LimitLine } from './sensorLimits';
import { OriginIcon } from '@/components/DataOrigin';
import { etaText, formatReading } from '@/lib/predict/text';
import type { ExpectedSeriesResponse } from '@/lib/predict/types';

interface Props {
  data: TelemetryPoint[];
  unit: string;
  name: string;
  color: string;
  /** Alarm limits to draw (and to keep inside the y axis). */
  limits?: LimitLine[];
  /** Time window; defaults to the extent of the data. */
  from?: number;
  to?: number;
  /** Fewer time ticks for narrow charts. */
  compact?: boolean;
  /**
   * What the point is expected to read: drawn behind the reading as a dashed
   * gray line inside a faint band of normal variation, with a legend. When it
   * carries a projection (the point has an early warning), the chart is
   * extended past "now" and the projected path is drawn dotted.
   */
  expected?: ExpectedSeriesResponse | null;
}

const EXPECTED_HEX = '#9ca3af';
/** The projection may widen the chart by at most this share of the period shown. */
const MAX_FUTURE_SHARE = 0.6;

interface Row {
  t: number;
  value?: number | null;
  band?: [number, number];
  exp?: number;
  expBand?: [number, number];
  proj?: number;
}

/** Linear interpolation of the expected line at time `t` (undefined outside its extent). */
function expectedAt(points: { t: number; expected: number; low: number; high: number }[], t: number) {
  if (points.length === 0 || t < points[0].t || t > points[points.length - 1].t) return undefined;
  let lo = 0;
  let hi = points.length - 1;
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if (points[mid].t <= t) lo = mid;
    else hi = mid;
  }
  const a = points[lo];
  const b = points[hi];
  const f = b.t > a.t ? (t - a.t) / (b.t - a.t) : 0;
  const mix = (x: number, y: number) => x + (y - x) * f;
  return { exp: mix(a.expected, b.expected), expBand: [mix(a.low, b.low), mix(a.high, b.high)] as [number, number] };
}

/**
 * The one sensor chart used across the app: real time axis (gaps stay gaps),
 * round ticks, no negative axis for quantities that cannot be negative, binary
 * points as steps, and the point's alarm limits always drawn.
 */
export default function SensorTrendChart({ data, unit, name, color, limits = [], from, to, compact = false, expected = null }: Props) {
  const model = useMemo(() => {
    // Long ranges: a point may stand for a whole bucket and carry its min / max.
    type Bucketed = TelemetryPoint & { min?: number; max?: number };
    const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : undefined);
    const rows = (data as Bucketed[])
      .map((p) => {
        const lo = num(p.min);
        const hi = num(p.max);
        return {
          t: Date.parse(p.timestamp),
          value: Number(p.value),
          band: lo !== undefined && hi !== undefined && hi > lo ? ([lo, hi] as [number, number]) : undefined,
        };
      })
      .filter((p) => !Number.isNaN(p.t) && !Number.isNaN(p.value))
      .sort((a, b) => a.t - b.t);
    const start = from ?? rows[0]?.t ?? 0;
    const end = to ?? rows[rows.length - 1]?.t ?? 1;
    // Break the line where samples are missing (more than 2.5 sample intervals apart).
    const gaps = rows.slice(1).map((r, i) => r.t - rows[i].t).sort((a, b) => a - b);
    const typical = gaps.length ? gaps[Math.floor(gaps.length / 2)] : 0;
    const points: Row[] = [];
    const hasBand = rows.some((r) => r.band);
    rows.forEach((r, i) => {
      if (i > 0 && typical > 0 && r.t - rows[i - 1].t > typical * 2.5) points.push({ t: rows[i - 1].t + 1, value: null });
      points.push(r);
    });

    // Expected line and band, laid onto the reading's own timestamps so the reading is never broken up.
    const status = isStatusUnit(unit);
    const exp = status
      ? []
      : (expected?.points ?? [])
          .map((p) => ({ t: Date.parse(p.timestamp), expected: p.expected, low: p.low, high: p.high }))
          .filter((p) => !Number.isNaN(p.t) && [p.expected, p.low, p.high].every(Number.isFinite))
          .sort((a, b) => a.t - b.t);
    const hasExpected = exp.length > 1 && rows.length > 0;
    if (hasExpected) for (const p of points) Object.assign(p, expectedAt(exp, p.t));

    // Projection: from the latest reading towards the limit, past "now".
    let chartEnd = end;
    let hasProjection = false;
    const lastRow = rows[rows.length - 1];
    const path = (expected?.projection ?? [])
      .map((p) => ({ t: Date.parse(p.timestamp), value: p.value }))
      .filter((p) => Number.isFinite(p.t) && Number.isFinite(p.value))
      .sort((a, b) => a.t - b.t);
    if (!status && hasExpected && lastRow && path.length > 1 && path[path.length - 1].t > lastRow.t) {
      const maxEnd = end + (end - start) * MAX_FUTURE_SHARE;
      chartEnd = Math.max(end, Math.min(path[path.length - 1].t, maxEnd));
      const anchor = points[points.length - 1];
      anchor.proj = lastRow.value;
      let previous = { t: lastRow.t, value: lastRow.value };
      for (const p of path) {
        if (p.t <= lastRow.t) continue;
        if (p.t > chartEnd) {
          // Cut the path at the edge of the chart.
          const f = (chartEnd - previous.t) / (p.t - previous.t);
          if (f > 0) points.push({ t: chartEnd, proj: previous.value + (p.value - previous.value) * f });
          break;
        }
        points.push({ t: p.t, proj: p.value });
        previous = p;
      }
      hasProjection = points.length > 0 && points[points.length - 1].proj !== undefined && points[points.length - 1].t > lastRow.t;
    }

    const axis = niceAxis(
      [
        ...rows.map((r) => r.value),
        ...rows.flatMap((r) => r.band ?? []),
        ...limits.map((l) => l.value),
        ...points.flatMap((p) => [...(p.expBand ?? []), ...(p.proj !== undefined ? [p.proj] : [])]),
      ],
      unit,
    );
    return { points, start, end, chartEnd, axis, hasBand, hasExpected, hasProjection, ticks: timeTicks(start, chartEnd, compact ? 4 : 6) };
  }, [data, unit, limits, from, to, compact, expected]);

  const span = model.chartEnd - model.start;
  const status = isStatusUnit(unit);

  const chart = (
    <ResponsiveContainer width="100%" height="100%">
      <ComposedChart data={model.points} margin={{ top: 8, right: 10, bottom: 0, left: 0 }}>
        <CartesianGrid strokeDasharray="3 3" stroke="#1f1f33" />
        <XAxis
          dataKey="t"
          type="number"
          scale="time"
          domain={[model.start, model.chartEnd]}
          ticks={model.ticks}
          tickFormatter={(v) => formatAxisTime(Number(v), span)}
          stroke="#3a3a4a"
          tick={{ fontSize: 10, fill: '#8a8a9a' }}
        />
        <YAxis
          domain={model.axis.domain}
          ticks={model.axis.ticks}
          stroke="#3a3a4a"
          tick={{ fontSize: 10, fill: '#8a8a9a' }}
          width={status ? 46 : 40}
          tickFormatter={(v) => formatAxisValue(Number(v), unit)}
        />
        <Tooltip
          contentStyle={{ backgroundColor: '#111118', border: '1px solid #333', borderRadius: 8, fontSize: 12 }}
          labelFormatter={(v) => formatFullTime(Number(v))}
          formatter={(val, key, item) => {
            const series = String((item as { dataKey?: unknown } | undefined)?.dataKey ?? key);
            if (series === 'expBand' && Array.isArray(val)) {
              return [`${formatValue(Number(val[0]), unit)} – ${formatValue(Number(val[1]), unit)}`, 'Normal range'];
            }
            if (series === 'exp') return [formatValue(Number(val), unit), 'Expected'];
            if (series === 'proj') return [formatValue(Number(val), unit), 'Projected'];
            return Array.isArray(val)
              ? [`${formatValue(Number(val[0]), unit)} – ${formatValue(Number(val[1]), unit)}`, 'Min – max in period']
              : [formatValue(Number(val), unit), series === 'value' && model.hasBand ? `${name} (bucket)` : name];
          }}
        />
        {!status &&
          limits.map((l) => (
            <ReferenceLine
              key={`${l.direction}-${l.value}`}
              y={l.value}
              stroke="#f59e0b"
              strokeOpacity={0.85}
              strokeDasharray="6 4"
              label={{
                value: l.label,
                position: l.direction === 'above' ? 'insideBottomLeft' : 'insideTopLeft',
                fill: '#fbbf24',
                fontSize: 10,
              }}
            />
          ))}
        {model.hasExpected && (
          <Area type="linear" dataKey="expBand" stroke="none" fill={EXPECTED_HEX} fillOpacity={0.13} connectNulls isAnimationActive={false} activeDot={false} />
        )}
        {model.hasExpected && (
          <Line type="linear" dataKey="exp" stroke={EXPECTED_HEX} strokeWidth={1.25} strokeDasharray="5 4" dot={false} activeDot={false} connectNulls isAnimationActive={false} />
        )}
        {model.hasProjection && (
          <ReferenceLine x={model.end} stroke="#6b7280" strokeDasharray="2 3" label={{ value: 'now', position: 'insideTopRight', fill: '#9ca3af', fontSize: 10 }} />
        )}
        {model.hasBand && (
          <Area type="linear" dataKey="band" stroke="none" fill={color} fillOpacity={0.2} connectNulls={false} isAnimationActive={false} />
        )}
        <Line
          type={status ? 'stepAfter' : 'linear'}
          dataKey="value"
          stroke={color}
          strokeWidth={2}
          dot={false}
          activeDot={{ r: 4, fill: color }}
          connectNulls={false}
          isAnimationActive={false}
        />
        {model.hasProjection && (
          <Line type="linear" dataKey="proj" stroke={color} strokeWidth={2} strokeDasharray="2 5" strokeLinecap="round" dot={false} activeDot={false} connectNulls isAnimationActive={false} />
        )}
      </ComposedChart>
    </ResponsiveContainer>
  );

  if (!model.hasExpected || !expected) return chart;
  const p = expected.prediction;
  const swatch = 'inline-block h-0 w-4 flex-shrink-0 border-t-2';
  return (
    <div className="flex h-full w-full flex-col">
      <div className="min-h-0 flex-1">{chart}</div>
      <div
        data-testid="trend-legend"
        data-projection={model.hasProjection ? 'true' : 'false'}
        className="flex flex-shrink-0 flex-wrap items-center gap-x-3 gap-y-0.5 pl-10 pt-1 text-[10px] leading-tight text-gray-400"
      >
        <span className="inline-flex items-center gap-1">
          <span className={swatch} style={{ borderColor: color }} aria-hidden="true" />
          {expected.origin === 'real' && <OriginIcon origin="real" className="!h-3 !w-3" detail="readings fed by the building" />}
          Reading
        </span>
        <span className="inline-flex items-center gap-1">
          <span className={`${swatch} border-dashed`} style={{ borderColor: EXPECTED_HEX }} aria-hidden="true" />
          {expected.origin === 'test' && <OriginIcon origin="test" className="!h-3 !w-3" detail={expected.detail} />}
          <span title={expected.detail}>{expected.basis === 'history' ? "Expected (from this sensor's own history)" : 'Expected'}</span>
        </span>
        <span className="inline-flex items-center gap-1">
          <span className="inline-block h-2 w-4 flex-shrink-0 rounded-[1px]" style={{ backgroundColor: EXPECTED_HEX, opacity: 0.3 }} aria-hidden="true" />
          Normal range
        </span>
        {model.hasProjection && p && (
          <span className="inline-flex items-center gap-1 text-sky-200">
            <span className={`${swatch} border-dotted`} style={{ borderColor: color }} aria-hidden="true" />
            Projected{p.limit && p.etaHours !== undefined ? `: ${formatReading(p.limit.value, unit)} ${etaText(p)}` : ''}
          </span>
        )}
      </div>
    </div>
  );
}

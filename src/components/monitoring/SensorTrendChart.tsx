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
}

/**
 * The one sensor chart used across the app: real time axis (gaps stay gaps),
 * round ticks, no negative axis for quantities that cannot be negative, binary
 * points as steps, and the point's alarm limits always drawn.
 */
export default function SensorTrendChart({ data, unit, name, color, limits = [], from, to, compact = false }: Props) {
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
    const points: { t: number; value: number | null; band?: [number, number] }[] = [];
    const hasBand = rows.some((r) => r.band);
    rows.forEach((r, i) => {
      if (i > 0 && typical > 0 && r.t - rows[i - 1].t > typical * 2.5) points.push({ t: rows[i - 1].t + 1, value: null });
      points.push(r);
    });
    const axis = niceAxis(
      [...rows.map((r) => r.value), ...rows.flatMap((r) => r.band ?? []), ...limits.map((l) => l.value)],
      unit,
    );
    return { points, start, end, axis, hasBand, ticks: timeTicks(start, end, compact ? 4 : 6) };
  }, [data, unit, limits, from, to, compact]);

  const span = model.end - model.start;
  const status = isStatusUnit(unit);

  return (
    <ResponsiveContainer width="100%" height="100%">
      <ComposedChart data={model.points} margin={{ top: 8, right: 10, bottom: 0, left: 0 }}>
        <CartesianGrid strokeDasharray="3 3" stroke="#1f1f33" />
        <XAxis
          dataKey="t"
          type="number"
          scale="time"
          domain={[model.start, model.end]}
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
          formatter={(val, key) =>
            Array.isArray(val)
              ? [`${formatValue(Number(val[0]), unit)} – ${formatValue(Number(val[1]), unit)}`, 'Min – max in period']
              : [formatValue(Number(val), unit), key === 'value' && model.hasBand ? `${name} (bucket)` : name]
          }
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
      </ComposedChart>
    </ResponsiveContainer>
  );
}

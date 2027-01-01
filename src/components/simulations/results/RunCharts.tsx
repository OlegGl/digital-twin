'use client';

import { useMemo, type ReactNode } from 'react';
import {
  Area, CartesianGrid, ComposedChart, Line, ReferenceArea, ReferenceLine, ResponsiveContainer, Tooltip, XAxis, YAxis,
} from 'recharts';
import { OriginIcon } from '@/components/DataOrigin';
import type { SeriesRow, SimulationResult } from '@/lib/simulations/types';
import { RESOLUTION_WORDS, momentWords, rowSpanWords, shadedSpans, timeAxis } from './logic';

// Same conventions as the plant model's charts: one y-axis per chart, a shared time axis.
const AXIS = { stroke: '#3a3a4a', tick: { fontSize: 10, fill: '#8a8a9a' } } as const;
const TOOLTIP = {
  contentStyle: { background: '#16161f', border: '1px solid #2a2a3a', borderRadius: 6, fontSize: 12 },
  labelStyle: { color: '#9ca3af' },
  itemStyle: { color: '#e5e7eb' },
} as const;
/**
 * Scenario in blue, baseline in thin gray (a gray dark enough to be told from
 * the blue by every reader: checked with the palette validator on this card's
 * surface). Status colours and the violet of the test-data mark are never a line.
 */
const SCENARIO = '#38bdf8';
const SCENARIO_2 = '#60a5fa';
const BASELINE = '#7f8695';
const IN_SERVICE = '#cbd5e1';
const LIMIT = '#6b7280';
const SHADE = '#9ca3af';
const MARGIN = { top: 8, right: 14, bottom: 0, left: -18 } as const;

const int = (v: number) => Math.round(v).toLocaleString('en-US');
const compact = (v: number) => (Math.abs(v) >= 1000 ? `${(v / 1000).toFixed(Math.abs(v) >= 10_000 ? 0 : 1)}k` : String(Math.round(v * 10) / 10));

interface Point {
  t: number;
  outReal: number | null;
  outGenerated: number | null;
  outScenario: number | null;
  loopBase: number;
  loopScenario: number;
  /** Lowest and highest of the scenario's loop inside the row — drawn only when a row is more than one step. */
  loopRange: [number, number];
  firingBase: number;
  firingScenario: number;
  available: number;
  unmetHeating: number;
  unmetCooling: number;
  unmetBase: number;
  kwBase: number;
  kwScenario: number;
  gasBase: number;
  gasScenario: number;
}

const isGenerated = (row: SeriesRow) => row.weatherOrigin === 'generated' || row.weatherOrigin === 'mixed';

function pointsOf(rows: SeriesRow[], weatherChanged: boolean): Point[] {
  return rows.map((row, i) => {
    const b = row.baseline;
    const s = row.scenario;
    const generated = isGenerated(row);
    const previousGenerated = i > 0 ? isGenerated(rows[i - 1]) : generated;
    return {
      t: row.t,
      // Where the origin changes, both lines carry the point so they meet.
      outReal: !generated || !previousGenerated ? b.outdoorF.mean : null,
      outGenerated: generated || previousGenerated ? b.outdoorF.mean : null,
      outScenario: weatherChanged ? s.outdoorF.mean : null,
      loopBase: b.loopSupplyF.mean,
      loopScenario: s.loopSupplyF.mean,
      loopRange: [s.loopSupplyF.min, s.loopSupplyF.max],
      firingBase: b.boilersFiringPeak,
      firingScenario: s.boilersFiringPeak,
      available: s.boilersAvailableMin,
      // A shortfall inside an hour or a day must not be averaged away: the highest of the row.
      unmetHeating: s.unmetHeatingKbtuH.peak,
      unmetCooling: s.unmetCoolingKbtuH.peak,
      unmetBase: b.unmetHeatingKbtuH.peak + b.unmetCoolingKbtuH.peak,
      kwBase: b.electricKw.mean,
      kwScenario: s.electricKw.mean,
      gasBase: b.gasThermsH.mean,
      gasScenario: s.gasThermsH.mean,
    };
  });
}

function Swatch({ color, dash, label, thin, band }: { color: string; dash?: string; label: string; thin?: boolean; band?: boolean }) {
  return (
    <span className="inline-flex items-center gap-1 whitespace-nowrap">
      <svg width="16" height="8" aria-hidden="true">
        {band
          ? <rect x="0" y="0" width="16" height="8" fill={color} fillOpacity={0.22} />
          : <line x1="0" y1="4" x2="16" y2="4" stroke={color} strokeWidth={thin ? 1.25 : 2} strokeDasharray={dash} />}
      </svg>
      {label}
    </span>
  );
}

function Card({ title, unit, marks, caption, testId, children }: {
  title: string; unit: string; marks: ReactNode; caption?: ReactNode; testId: string; children: ReactNode;
}) {
  return (
    <section data-testid={testId} className="min-w-0 rounded-lg border border-gray-800 bg-[#111118] p-3">
      <h3 className="mb-1 flex flex-wrap items-center gap-x-1.5 gap-y-0.5 text-xs font-medium text-gray-200">
        {marks}
        <span>{title}</span>
        <span className="font-normal text-gray-500">({unit})</span>
      </h3>
      <div className="h-44 w-full">{children}</div>
      {caption && <p className="mt-1 flex flex-wrap gap-x-3 gap-y-0.5 text-[11px] leading-snug text-gray-500">{caption}</p>}
    </section>
  );
}

/**
 * Baseline (thin gray) against scenario (blue) over the whole window of a run,
 * whatever its length: the outdoor temperature that drives both, then the
 * loop, boilers, any shortfall, electric demand and gas.
 *
 * The time axis is Seattle time and is ticked by the length of the run — times
 * of day with the date at each midnight for a run of a day or two, dates for
 * weeks, the 1st and 15th or the months for longer — and every tooltip names
 * the full date. Where a row is an hour or a day, lines are means of the row,
 * a shortfall is the highest of the row, and the band around the loop line is
 * the lowest and highest the loop reached inside the row.
 */
export default function RunCharts({ result, rows }: { result: SimulationResult; rows: SeriesRow[] }) {
  const weatherChanged = result.weather.scenarioChanged;
  const points = useMemo(() => pointsOf(rows, weatherChanged), [rows, weatherChanged]);
  const from = result.window.from;
  const to = Math.max(result.window.to, from + 1);
  // Long runs are drawn two to a row, so their axis has room for more ticks.
  const maxTicks = result.resolution === '15min' ? 6 : 8;
  const axis = useMemo(() => timeAxis(from, to, maxTicks), [from, to, maxTicks]);
  const spans = useMemo(() => shadedSpans(result.items, result.window), [result.items, result.window]);
  if (points.length === 0) return null;

  const p = result.plant;
  const words = RESOLUTION_WORDS[result.resolution];
  const aggregated = result.resolution !== '15min';
  const changed = !result.comparison.identical || weatherChanged;
  const flask = <OriginIcon origin="test" detail={result.outputDetail} />;
  const { real, forecast, generated } = result.weather.points;
  const hasUnmetHeating = points.some((r) => r.unmetHeating > 0);
  const hasUnmetCooling = points.some((r) => r.unmetCooling > 0);
  const hasUnmetBase = points.some((r) => r.unmetBase > 0);
  const hasUnmet = hasUnmetHeating || hasUnmetCooling || hasUnmetBase;
  // Long runs are drawn two to a row so a day is more than a hair wide; hovering is tied between charts only for short runs.
  const sync = points.length <= 800 ? 'simulation-run' : undefined;
  const mean = (unit: string) => (words.mean ? `${unit}, ${words.mean}` : unit);
  const peak = (unit: string) => (words.peak ? `${unit}, ${words.peak}` : unit);

  const label = (t: unknown) => `${rowSpanWords(Number(t), result.resolution)} · Seattle time`;
  const xAxis = (
    <XAxis
      dataKey="t" type="number" scale="time" domain={[from, to]} ticks={axis.ticks} tickFormatter={axis.format}
      interval="preserveStartEnd" minTickGap={12} {...AXIS}
    />
  );
  const grid = <CartesianGrid stroke="#1f1f33" vertical={false} />;
  const shading = spans.map((s) => (
    <ReferenceArea key={`${s.from}-${s.to}`} x1={s.from} x2={s.to} fill={SHADE} fillOpacity={0.1} stroke="none" ifOverflow="hidden" />
  ));
  const shadeNote = spans.length > 0 ? <Swatch color={SHADE} band label="an item applies" /> : null;
  const pair = <><Swatch color={BASELINE} thin label="baseline" />{changed && <Swatch color={SCENARIO} label="scenario" />}</>;
  const names: Record<string, string> = {
    outReal: 'Baseline', outGenerated: 'Baseline (generated)', outScenario: 'Scenario',
    loopBase: 'Baseline', loopScenario: 'Scenario', loopRange: 'Scenario, lowest to highest',
    firingBase: 'Firing, baseline', firingScenario: 'Firing, scenario', available: 'In service, scenario',
    unmetHeating: 'Heating unmet', unmetCooling: 'Cooling unmet', unmetBase: 'Unmet in the baseline',
    kwBase: 'Baseline', kwScenario: 'Scenario', gasBase: 'Baseline', gasScenario: 'Scenario',
  };
  const nameOf = (key: unknown) => names[String(key)] ?? String(key);
  const line = { dot: false, isAnimationActive: false, activeDot: { r: 3 } } as const;
  const degrees = (val: unknown, name: unknown): [string, string] => (
    Array.isArray(val) ? [`${Number(val[0]).toFixed(1)} to ${Number(val[1]).toFixed(1)} °F`, nameOf(name)] : [`${Number(val).toFixed(1)} °F`, nameOf(name)]
  );

  return (
    <section data-testid="simres-charts" data-resolution={result.resolution} data-axis-unit={axis.unit} data-axis-dated={axis.dated} data-axis-ticks={axis.ticks.map(axis.format).join('|')}>
      <h2 className="mb-2 flex flex-wrap items-center gap-x-1.5 gap-y-0.5 text-xs font-semibold uppercase tracking-wider text-gray-500">
        Baseline against scenario {flask}
        <span className="font-normal normal-case tracking-normal">
          · {momentWords(from)} to {momentWords(result.window.to)} · Seattle time · each point is {words.row}
        </span>
      </h2>
      <div className={`grid grid-cols-1 gap-3 md:grid-cols-2 ${aggregated ? '' : 'xl:grid-cols-3'}`}>
        <Card
          testId="simres-chart-outdoor"
          title="Outdoor temperature — input"
          unit={mean('°F')}
          marks={<>
            {real + forecast > 0 && <OriginIcon origin="real" detail="baseline: observed and forecast, National Weather Service" />}
            {(generated > 0 || weatherChanged) && (
              <OriginIcon origin="test" detail={weatherChanged ? 'scenario weather is generated for this simulation, not a forecast' : 'generated Seattle climate profile where no real value exists'} />
            )}
          </>}
          caption={<>
            {real + forecast > 0 && <Swatch color={BASELINE} thin label="baseline (observed, forecast)" />}
            {generated > 0 && <Swatch color={BASELINE} thin dash="1 3" label="baseline (generated)" />}
            {weatherChanged && <Swatch color={SCENARIO} label="scenario (generated)" />}
            {shadeNote}
          </>}
        >
          <ResponsiveContainer width="100%" height="100%" minWidth={0}>
            <ComposedChart data={points} syncId={sync} margin={MARGIN}>
              {grid}
              {xAxis}
              <YAxis unit="°" domain={['auto', 'auto']} {...AXIS} />
              <Tooltip {...TOOLTIP} labelFormatter={label} formatter={degrees} />
              {shading}
              <Line type="monotone" dataKey="outReal" stroke={BASELINE} strokeWidth={1.25} connectNulls={false} {...line} />
              <Line type="monotone" dataKey="outGenerated" stroke={BASELINE} strokeWidth={1.25} strokeDasharray="1 3" connectNulls={false} {...line} />
              {weatherChanged && <Line type="monotone" dataKey="outScenario" stroke={SCENARIO} strokeWidth={2} {...line} />}
            </ComposedChart>
          </ResponsiveContainer>
        </Card>

        <Card
          testId="simres-chart-loop"
          title="Condenser loop temperature"
          unit={mean('°F')}
          marks={flask}
          caption={<>
            {pair}
            {aggregated && changed && <Swatch color={SCENARIO} band label={`scenario, lowest to ${words.peak}`} />}
            <Swatch color={LIMIT} dash="4 3" label={`setpoints ${p.loopLowF}° and ${p.loopHighF}°`} />
            <Swatch color={LIMIT} dash="1 3" label={`heat pumps trip at ${p.loopTripLowF}° and ${p.loopTripHighF}°`} />
            {shadeNote}
          </>}
        >
          <ResponsiveContainer width="100%" height="100%" minWidth={0}>
            <ComposedChart data={points} syncId={sync} margin={MARGIN}>
              {grid}
              {xAxis}
              <YAxis unit="°" domain={[p.loopTripLowF - 5, p.loopTripHighF + 5]} ticks={[p.loopTripLowF, p.loopLowF, p.loopHighF, p.loopTripHighF]} allowDataOverflow {...AXIS} />
              <Tooltip {...TOOLTIP} labelFormatter={label} formatter={degrees} />
              {shading}
              <ReferenceLine y={p.loopHighF} stroke={LIMIT} strokeDasharray="4 3" />
              <ReferenceLine y={p.loopLowF} stroke={LIMIT} strokeDasharray="4 3" />
              <ReferenceLine y={p.loopTripHighF} stroke={LIMIT} strokeDasharray="1 3" />
              <ReferenceLine y={p.loopTripLowF} stroke={LIMIT} strokeDasharray="1 3" />
              {aggregated && changed && <Area type="monotone" dataKey="loopRange" stroke="none" fill={SCENARIO} fillOpacity={0.22} isAnimationActive={false} activeDot={false} />}
              <Line type="monotone" dataKey="loopBase" stroke={BASELINE} strokeWidth={1.25} {...line} />
              {changed && <Line type="monotone" dataKey="loopScenario" stroke={SCENARIO} strokeWidth={2} {...line} />}
            </ComposedChart>
          </ResponsiveContainer>
        </Card>

        <Card
          testId="simres-chart-boilers"
          title="Boilers firing and in service"
          unit={aggregated ? `of ${p.boilerCount}; most firing, fewest in service in the ${result.resolution}` : `of ${p.boilerCount}`}
          marks={flask}
          caption={<>
            <Swatch color={BASELINE} thin label="firing, baseline" />
            {changed && <Swatch color={SCENARIO} label="firing, scenario" />}
            {changed && <Swatch color={IN_SERVICE} dash="5 4" label="in service, scenario" />}
            {shadeNote}
          </>}
        >
          <ResponsiveContainer width="100%" height="100%" minWidth={0}>
            <ComposedChart data={points} syncId={sync} margin={MARGIN}>
              {grid}
              {xAxis}
              <YAxis domain={[0, p.boilerCount]} ticks={[0, 2, 4, 6, 8].filter((n) => n <= p.boilerCount)} allowDecimals={false} {...AXIS} />
              <Tooltip {...TOOLTIP} labelFormatter={label} formatter={(val, name) => [`${val} of ${p.boilerCount}`, nameOf(name)]} />
              {shading}
              <Line type="stepAfter" dataKey="firingBase" stroke={BASELINE} strokeWidth={1.25} {...line} />
              {changed && <Line type="stepAfter" dataKey="available" stroke={IN_SERVICE} strokeWidth={1.5} strokeDasharray="5 4" {...line} />}
              {changed && <Line type="stepAfter" dataKey="firingScenario" stroke={SCENARIO} strokeWidth={2} {...line} />}
            </ComposedChart>
          </ResponsiveContainer>
        </Card>

        {hasUnmet && (
          <Card
            testId="simres-chart-unmet"
            title="Unmet heating and cooling"
            unit={peak('kBtu/h')}
            marks={flask}
            caption={<>
              {hasUnmetHeating && <Swatch color={SCENARIO} label="heating unmet, scenario" />}
              {hasUnmetCooling && <Swatch color={SCENARIO_2} dash="5 4" label="cooling unmet, scenario" />}
              {hasUnmetBase && <Swatch color={BASELINE} thin label="unmet in the baseline" />}
              {shadeNote}
            </>}
          >
            <ResponsiveContainer width="100%" height="100%" minWidth={0}>
              <ComposedChart data={points} syncId={sync} margin={MARGIN}>
                {grid}
                {xAxis}
                <YAxis domain={[0, 'auto']} tickFormatter={compact} {...AXIS} />
                <Tooltip {...TOOLTIP} labelFormatter={label} formatter={(val, name) => [`${int(Number(val))} kBtu/h`, nameOf(name)]} />
                {shading}
                {hasUnmetBase && <Line type="monotone" dataKey="unmetBase" stroke={BASELINE} strokeWidth={1.25} {...line} />}
                {hasUnmetHeating && <Line type="monotone" dataKey="unmetHeating" stroke={SCENARIO} strokeWidth={2} {...line} />}
                {hasUnmetCooling && <Line type="monotone" dataKey="unmetCooling" stroke={SCENARIO_2} strokeWidth={2} strokeDasharray="5 4" {...line} />}
              </ComposedChart>
            </ResponsiveContainer>
          </Card>
        )}

        <Card testId="simres-chart-electric" title="Electric demand, whole block" unit={mean('kW')} marks={flask} caption={<>{pair}{shadeNote}</>}>
          <ResponsiveContainer width="100%" height="100%" minWidth={0}>
            <ComposedChart data={points} syncId={sync} margin={MARGIN}>
              {grid}
              {xAxis}
              <YAxis domain={[(min: number) => Math.floor(min / 100) * 100, (max: number) => Math.ceil(max / 100) * 100]} tickFormatter={compact} {...AXIS} />
              <Tooltip {...TOOLTIP} labelFormatter={label} formatter={(val, name) => [`${int(Number(val))} kW`, nameOf(name)]} />
              {shading}
              <Line type="monotone" dataKey="kwBase" stroke={BASELINE} strokeWidth={1.25} {...line} />
              {changed && <Line type="monotone" dataKey="kwScenario" stroke={SCENARIO} strokeWidth={2} {...line} />}
            </ComposedChart>
          </ResponsiveContainer>
        </Card>

        <Card testId="simres-chart-gas" title="Gas use, boilers and hot water" unit={mean('therms/h')} marks={flask} caption={<>{pair}{shadeNote}</>}>
          <ResponsiveContainer width="100%" height="100%" minWidth={0}>
            <ComposedChart data={points} syncId={sync} margin={MARGIN}>
              {grid}
              {xAxis}
              <YAxis domain={[0, 'auto']} tickFormatter={compact} {...AXIS} />
              <Tooltip {...TOOLTIP} labelFormatter={label} formatter={(val, name) => [`${Number(val).toFixed(1)} therms/h`, nameOf(name)]} />
              {shading}
              <Line type="monotone" dataKey="gasBase" stroke={BASELINE} strokeWidth={1.25} {...line} />
              {changed && <Line type="monotone" dataKey="gasScenario" stroke={SCENARIO} strokeWidth={2} {...line} />}
            </ComposedChart>
          </ResponsiveContainer>
        </Card>
      </div>
    </section>
  );
}

'use client';

import { useMemo, type ReactNode } from 'react';
import {
  CartesianGrid, Line, LineChart, ReferenceArea, ReferenceLine, ResponsiveContainer, Tooltip, XAxis, YAxis,
} from 'recharts';
import { OriginIcon } from '@/components/DataOrigin';
import type { WhatIfResponse } from '@/lib/whatif';

// ─── shared bits (same conventions as the plant model's charts) ──────────────

const AXIS = { stroke: '#3a3a4a', tick: { fontSize: 10, fill: '#8a8a9a' } } as const;
const TOOLTIP = {
  contentStyle: { background: '#16161f', border: '1px solid #2a2a3a', borderRadius: 6, fontSize: 12 },
  labelStyle: { color: '#9ca3af' },
  itemStyle: { color: '#e5e7eb' },
} as const;
/** Scenario in blue, baseline in thin gray. Status colours and the violet of the test-data mark are never a line. */
const SCENARIO = '#38bdf8';
const SCENARIO_2 = '#60a5fa';
const BASELINE = '#9ca3af';
const LIMIT = '#6b7280';
const SYNC = 'what-if';
const MARGIN = { top: 8, right: 12, bottom: 0, left: -18 } as const;
/** The block's own time, so the axis agrees with the times in the findings. */
const ZONE = 'America/Los_Angeles';

const int = (v: number) => Math.round(v).toLocaleString('en-US');
const compact = (v: number) => (Math.abs(v) >= 1000 ? `${(v / 1000).toFixed(Math.abs(v) >= 10_000 ? 0 : 1)}k` : String(Math.round(v * 10) / 10));
const dayHour = (t: number) => new Date(t).toLocaleString('en-US', { weekday: 'short', hour: 'numeric', timeZone: ZONE });
const dayClock = (t: number) => new Date(t).toLocaleString('en-US', { weekday: 'short', hour: 'numeric', minute: '2-digit', timeZone: ZONE });
const signed = (v: number, digits = 0) => `${v >= 0 ? '+' : '−'}${Math.abs(v).toLocaleString('en-US', { maximumFractionDigits: digits, minimumFractionDigits: digits })}`;

interface Row {
  t: number;
  outReal: number | null;
  outGenerated: number | null;
  outScenario: number | null;
  loopBase: number;
  loopScenario: number;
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

function rowsOf(r: WhatIfResponse): Row[] {
  return r.baseline.rows.map((b, i) => {
    const s = r.scenario.rows[i];
    const input = r.inputs.baseline[i];
    const generated = input.origin === 'generated';
    const previousGenerated = i > 0 ? r.inputs.baseline[i - 1].origin === 'generated' : generated;
    return {
      t: b.t,
      // Where the origin changes, both lines carry the point so they meet.
      outReal: !generated || !previousGenerated ? input.outdoorF : null,
      outGenerated: generated || previousGenerated ? input.outdoorF : null,
      outScenario: r.inputs.weatherChanged ? r.inputs.scenario[i].outdoorF : null,
      loopBase: b.loopSupplyF,
      loopScenario: s.loopSupplyF,
      firingBase: b.boilersFiring,
      firingScenario: s.boilersFiring,
      available: s.boilersAvailable,
      unmetHeating: s.unmetHeatingKbtuH,
      unmetCooling: s.unmetCoolingKbtuH,
      unmetBase: b.unmetHeatingKbtuH + b.unmetCoolingKbtuH,
      kwBase: b.electricKw,
      kwScenario: s.electricKw,
      gasBase: b.gasThermsH,
      gasScenario: s.gasThermsH,
    };
  });
}

function Swatch({ color, dash, label, thin }: { color: string; dash?: string; label: string; thin?: boolean }) {
  return (
    <span className="inline-flex items-center gap-1 whitespace-nowrap">
      <svg width="16" height="6" aria-hidden="true"><line x1="0" y1="3" x2="16" y2="3" stroke={color} strokeWidth={thin ? 1.25 : 2} strokeDasharray={dash} /></svg>
      {label}
    </span>
  );
}

function Card({ title, unit, marks, caption, testId, children }: {
  title: string;
  unit: string;
  marks: ReactNode;
  caption?: ReactNode;
  testId: string;
  children: ReactNode;
}) {
  return (
    <section data-testid={testId} className="min-w-0 rounded-lg border border-gray-800 bg-[#111118] p-3">
      <h3 className="mb-1 flex flex-wrap items-center gap-x-1.5 gap-y-0.5 text-xs font-medium text-gray-200">
        {marks}
        <span>{title}</span>
        <span className="font-normal text-gray-500">({unit})</span>
      </h3>
      <div className="h-40 w-full">{children}</div>
      {caption && <p className="mt-1 flex flex-wrap gap-x-3 gap-y-0.5 text-[11px] leading-snug text-gray-500">{caption}</p>}
    </section>
  );
}

// ─── summary of the differences ──────────────────────────────────────────────

function Tile({ label, value, sub, mark, testId }: { label: string; value: string; sub: string; mark: ReactNode; testId: string }) {
  return (
    <div data-testid={testId} className="min-w-0 rounded-lg border border-gray-800 bg-[#111118] p-3">
      <div className="mb-1 flex items-center gap-1.5">
        {mark}
        <span className="truncate text-xs font-medium text-gray-200" title={label}>{label}</span>
      </div>
      <div className="truncate text-sm font-semibold tabular-nums text-gray-100">{value}</div>
      <div className="truncate text-[11px] tabular-nums text-gray-500" title={sub}>{sub}</div>
    </div>
  );
}

/** The scenario's headline figures, each with its difference from the baseline. */
export function WhatIfSummary({ result }: { result: WhatIfResponse }) {
  const { baseline: b, scenario: s, delta } = result.comparison;
  const flask = <OriginIcon origin="test" detail={result.outputDetail} />;
  const band = `${result.plant.loopLowF}–${result.plant.loopHighF} °F`;
  const same = result.changeList.length === 0;
  const versus = (text: string) => (same ? 'baseline' : text);
  return (
    <div data-testid="whatif-summary" className="grid grid-cols-2 gap-3 md:grid-cols-3 xl:grid-cols-5">
      <Tile
        testId="whatif-tile-peak"
        label="Peak electric demand"
        mark={flask}
        value={`${int(s.peakKw)} kW`}
        sub={versus(`${signed(delta.peakKw)} kW (${signed(delta.peakKwPct, 1)} %) vs ${int(b.peakKw)}`)}
      />
      <Tile
        testId="whatif-tile-gas"
        label={`Gas over ${result.hours} h`}
        mark={flask}
        value={`${int(s.gasTherms)} therms`}
        sub={versus(`${signed(delta.gasTherms)} (${signed(delta.gasPct, 0)} %) vs ${int(b.gasTherms)}`)}
      />
      <Tile
        testId="whatif-tile-loop-min"
        label="Loop, lowest"
        mark={flask}
        value={`${s.loopMinF.toFixed(1)} °F`}
        sub={versus(`${signed(delta.loopMinF, 1)} °F vs ${b.loopMinF.toFixed(1)}`)}
      />
      <Tile
        testId="whatif-tile-loop-max"
        label="Loop, highest"
        mark={flask}
        value={`${s.loopMaxF.toFixed(1)} °F`}
        sub={versus(`${signed(delta.loopMaxF, 1)} °F vs ${b.loopMaxF.toFixed(1)}`)}
      />
      <Tile
        testId="whatif-tile-band"
        label="Hours out of band"
        mark={flask}
        value={`${s.hoursOutsideBand.toLocaleString('en-US', { maximumFractionDigits: 1 })} h`}
        sub={same ? `baseline · band ${band}` : `${signed(delta.hoursOutsideBand, 1)} h vs ${b.hoursOutsideBand.toLocaleString('en-US', { maximumFractionDigits: 1 })} · band ${band}`}
      />
    </div>
  );
}

// ─── charts ──────────────────────────────────────────────────────────────────

/**
 * Baseline (thin gray) against scenario (blue) on one shared time axis: the
 * outdoor temperature that drives both, then the loop, boilers, any shortfall,
 * electric demand and gas. One y-axis per chart.
 */
export function WhatIfCharts({ result }: { result: WhatIfResponse }) {
  const rows = useMemo(() => rowsOf(result), [result]);
  if (rows.length === 0) return null;
  const from = rows[0].t;
  const to = rows[rows.length - 1].t;
  const p = result.plant;
  const changed = result.changeList.length > 0;
  const flask = <OriginIcon origin="test" detail={result.outputDetail} />;
  const { real, forecast, generated } = result.weather.points;
  const hasUnmet = rows.some((r) => r.unmetHeating > 0 || r.unmetCooling > 0 || r.unmetBase > 0);
  const hasUnmetHeating = rows.some((r) => r.unmetHeating > 0);
  const hasUnmetCooling = rows.some((r) => r.unmetCooling > 0);
  const hasUnmetBase = rows.some((r) => r.unmetBase > 0);
  const label = (t: unknown) => `${dayClock(Number(t))} (Seattle)`;
  const axis = <XAxis dataKey="t" type="number" scale="time" domain={[from, to]} tickFormatter={dayHour} {...AXIS} minTickGap={56} />;
  const grid = <CartesianGrid strokeDasharray="3 3" stroke="#1f1f33" />;
  const outage = result.outage ? <ReferenceArea x1={result.outage.from} x2={result.outage.to} fill="#9ca3af" fillOpacity={0.1} stroke="none" /> : null;
  const outageNote = result.outage ? <span className="whitespace-nowrap">shaded: outage window</span> : null;
  const pair = <><Swatch color={BASELINE} thin label="baseline" />{changed && <Swatch color={SCENARIO} label="scenario" />}</>;
  const names: Record<string, string> = {
    outReal: 'Baseline', outGenerated: 'Baseline (generated)', outScenario: 'Scenario',
    loopBase: 'Baseline', loopScenario: 'Scenario',
    firingBase: 'Firing, baseline', firingScenario: 'Firing, scenario', available: 'In service, scenario',
    unmetHeating: 'Heating unmet', unmetCooling: 'Cooling unmet', unmetBase: 'Unmet in the baseline',
    kwBase: 'Baseline', kwScenario: 'Scenario', gasBase: 'Baseline', gasScenario: 'Scenario',
  };
  const nameOf = (key: unknown) => names[String(key)] ?? String(key);
  const lineProps = { dot: false, isAnimationActive: false } as const;

  return (
    <div data-testid="whatif-charts" className="grid grid-cols-1 gap-3 md:grid-cols-2 xl:grid-cols-3">
      <Card
        testId="whatif-chart-outdoor"
        title="Outdoor temperature — input"
        unit="°F"
        marks={<>
          {real + forecast > 0 && <OriginIcon origin="real" detail="baseline: observed and forecast, National Weather Service" />}
          {(generated > 0 || result.inputs.weatherChanged) && (
            <OriginIcon origin="test" detail={result.inputs.weatherChanged ? 'scenario weather is generated for this what-if, not a forecast' : 'generated Seattle climate profile where no real value exists'} />
          )}
        </>}
        caption={<>
          {real + forecast > 0 && <Swatch color={BASELINE} thin label="baseline (observed, forecast)" />}
          {generated > 0 && <Swatch color={BASELINE} thin dash="1 3" label="baseline (generated)" />}
          {result.inputs.weatherChanged && <Swatch color={SCENARIO} label="scenario (generated)" />}
        </>}
      >
        <ResponsiveContainer width="100%" height="100%" minWidth={0}>
          <LineChart data={rows} syncId={SYNC} margin={MARGIN}>
            {grid}
            {axis}
            <YAxis unit="°" domain={['auto', 'auto']} {...AXIS} />
            <Tooltip {...TOOLTIP} labelFormatter={label} formatter={(val, name) => [`${Number(val).toFixed(1)} °F`, nameOf(name)]} />
            <Line type="monotone" dataKey="outReal" stroke={BASELINE} strokeWidth={1.25} connectNulls={false} {...lineProps} />
            <Line type="monotone" dataKey="outGenerated" stroke={BASELINE} strokeWidth={1.25} strokeDasharray="1 3" connectNulls={false} {...lineProps} />
            {result.inputs.weatherChanged && <Line type="monotone" dataKey="outScenario" stroke={SCENARIO} strokeWidth={2} {...lineProps} />}
          </LineChart>
        </ResponsiveContainer>
      </Card>

      <Card
        testId="whatif-chart-loop"
        title="Condenser loop temperature"
        unit="°F"
        marks={flask}
        caption={<>
          {pair}
          <Swatch color={LIMIT} dash="4 3" label={`setpoints ${p.loopLowF}° and ${p.loopHighF}°`} />
          <Swatch color={LIMIT} dash="1 3" label={`heat pumps trip at ${p.loopTripLowF}° and ${p.loopTripHighF}°`} />
          {outageNote}
        </>}
      >
        <ResponsiveContainer width="100%" height="100%" minWidth={0}>
          <LineChart data={rows} syncId={SYNC} margin={MARGIN}>
            {grid}
            {axis}
            <YAxis unit="°" domain={[p.loopTripLowF - 5, p.loopTripHighF + 5]} ticks={[p.loopTripLowF, p.loopLowF, p.loopHighF, p.loopTripHighF]} {...AXIS} />
            <Tooltip {...TOOLTIP} labelFormatter={label} formatter={(val, name) => [`${Number(val).toFixed(1)} °F`, nameOf(name)]} />
            {outage}
            <ReferenceLine y={p.loopHighF} stroke={LIMIT} strokeDasharray="4 3" />
            <ReferenceLine y={p.loopLowF} stroke={LIMIT} strokeDasharray="4 3" />
            <ReferenceLine y={p.loopTripHighF} stroke={LIMIT} strokeDasharray="1 3" />
            <ReferenceLine y={p.loopTripLowF} stroke={LIMIT} strokeDasharray="1 3" />
            <Line type="monotone" dataKey="loopBase" stroke={BASELINE} strokeWidth={1.25} {...lineProps} />
            {changed && <Line type="monotone" dataKey="loopScenario" stroke={SCENARIO} strokeWidth={2} {...lineProps} />}
          </LineChart>
        </ResponsiveContainer>
      </Card>

      <Card
        testId="whatif-chart-boilers"
        title="Boilers firing and in service"
        unit={`of ${p.boilerCount}`}
        marks={flask}
        caption={<>
          <Swatch color={BASELINE} thin label="firing, baseline" />
          {changed && <Swatch color={SCENARIO} label="firing, scenario" />}
          {changed && <Swatch color="#cbd5e1" dash="5 4" label="in service, scenario" />}
          {outageNote}
        </>}
      >
        <ResponsiveContainer width="100%" height="100%" minWidth={0}>
          <LineChart data={rows} syncId={SYNC} margin={MARGIN}>
            {grid}
            {axis}
            <YAxis domain={[0, p.boilerCount]} ticks={[0, 2, 4, 6, 8].filter((n) => n <= p.boilerCount)} allowDecimals={false} {...AXIS} />
            <Tooltip {...TOOLTIP} labelFormatter={label} formatter={(val, name) => [`${val} of ${p.boilerCount}`, nameOf(name)]} />
            {outage}
            <Line type="stepAfter" dataKey="firingBase" stroke={BASELINE} strokeWidth={1.25} {...lineProps} />
            {changed && <Line type="stepAfter" dataKey="available" stroke="#cbd5e1" strokeWidth={1.5} strokeDasharray="5 4" {...lineProps} />}
            {changed && <Line type="stepAfter" dataKey="firingScenario" stroke={SCENARIO} strokeWidth={2} {...lineProps} />}
          </LineChart>
        </ResponsiveContainer>
      </Card>

      {hasUnmet && (
        <Card
          testId="whatif-chart-unmet"
          title="Unmet heating and cooling"
          unit="kBtu/h"
          marks={flask}
          caption={<>
            {hasUnmetHeating && <Swatch color={SCENARIO} label="heating unmet, scenario" />}
            {hasUnmetCooling && <Swatch color={SCENARIO_2} dash="5 4" label="cooling unmet, scenario" />}
            {hasUnmetBase && <Swatch color={BASELINE} thin label="unmet in the baseline" />}
          </>}
        >
          <ResponsiveContainer width="100%" height="100%" minWidth={0}>
            <LineChart data={rows} syncId={SYNC} margin={MARGIN}>
              {grid}
              {axis}
              <YAxis domain={[0, 'auto']} tickFormatter={compact} {...AXIS} />
              <Tooltip {...TOOLTIP} labelFormatter={label} formatter={(val, name) => [`${int(Number(val))} kBtu/h`, nameOf(name)]} />
              {outage}
              {hasUnmetBase && <Line type="monotone" dataKey="unmetBase" stroke={BASELINE} strokeWidth={1.25} {...lineProps} />}
              {hasUnmetHeating && <Line type="monotone" dataKey="unmetHeating" stroke={SCENARIO} strokeWidth={2} {...lineProps} />}
              {hasUnmetCooling && <Line type="monotone" dataKey="unmetCooling" stroke={SCENARIO_2} strokeWidth={2} strokeDasharray="5 4" {...lineProps} />}
            </LineChart>
          </ResponsiveContainer>
        </Card>
      )}

      <Card testId="whatif-chart-electric" title="Electric demand, whole block" unit="kW" marks={flask} caption={pair}>
        <ResponsiveContainer width="100%" height="100%" minWidth={0}>
          <LineChart data={rows} syncId={SYNC} margin={MARGIN}>
            {grid}
            {axis}
            <YAxis domain={[(min: number) => Math.floor(min / 100) * 100, (max: number) => Math.ceil(max / 100) * 100]} tickFormatter={compact} {...AXIS} />
            <Tooltip {...TOOLTIP} labelFormatter={label} formatter={(val, name) => [`${int(Number(val))} kW`, nameOf(name)]} />
            <Line type="monotone" dataKey="kwBase" stroke={BASELINE} strokeWidth={1.25} {...lineProps} />
            {changed && <Line type="monotone" dataKey="kwScenario" stroke={SCENARIO} strokeWidth={2} {...lineProps} />}
          </LineChart>
        </ResponsiveContainer>
      </Card>

      <Card testId="whatif-chart-gas" title="Gas use, boilers and hot water" unit="therms/h" marks={flask} caption={pair}>
        <ResponsiveContainer width="100%" height="100%" minWidth={0}>
          <LineChart data={rows} syncId={SYNC} margin={MARGIN}>
            {grid}
            {axis}
            <YAxis domain={[0, 'auto']} tickFormatter={compact} {...AXIS} />
            <Tooltip {...TOOLTIP} labelFormatter={label} formatter={(val, name) => [`${Number(val).toFixed(1)} therms/h`, nameOf(name)]} />
            <Line type="monotone" dataKey="gasBase" stroke={BASELINE} strokeWidth={1.25} {...lineProps} />
            {changed && <Line type="monotone" dataKey="gasScenario" stroke={SCENARIO} strokeWidth={2} {...lineProps} />}
          </LineChart>
        </ResponsiveContainer>
      </Card>
    </div>
  );
}

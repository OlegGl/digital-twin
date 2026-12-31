'use client';

import { useMemo, type ReactNode } from 'react';
import {
  Area, AreaChart, CartesianGrid, Line, LineChart, ReferenceLine, ResponsiveContainer, Tooltip, XAxis, YAxis,
} from 'recharts';
import { ModelWeatherFreshness } from '@/components/Freshness';
import { OriginIcon } from '@/components/DataOrigin';
import type { ModelResponse } from '@/lib/model';

// ─── shared bits (same conventions as the other charts in the app) ───────────

const AXIS = { stroke: '#3a3a4a', tick: { fontSize: 10, fill: '#8a8a9a' } } as const;
const TOOLTIP = {
  contentStyle: { background: '#16161f', border: '1px solid #2a2a3a', borderRadius: 6, fontSize: 12 },
  labelStyle: { color: '#9ca3af' },
  itemStyle: { color: '#e5e7eb' },
} as const;
/** Neutral series colours: status colours and the violet of the test-data mark are never used for a line. */
const PRIMARY = '#38bdf8';
const SECONDARY = '#9ca3af';
/** One blue or gray per structure, alternating so neighbours in the stack stay apart. */
const STACK = ['#38bdf8', '#64748b', '#60a5fa', '#cbd5e1', '#1d4ed8', '#94a3b8', '#475569', '#bae6fd'];
const SYNC = 'plant-model';

const int = (v: number) => Math.round(v).toLocaleString();
const compact = (v: number) => (Math.abs(v) >= 1000 ? `${(v / 1000).toFixed(Math.abs(v) >= 10_000 ? 0 : 1)}k` : String(Math.round(v * 10) / 10));
const dayHour = (t: number) => new Date(t).toLocaleString([], { weekday: 'short', hour: 'numeric' });
const dayClock = (t: number) => new Date(t).toLocaleString([], { weekday: 'short', hour: 'numeric', minute: '2-digit' });
const shortName = (name: string) => name.split(' — ')[0];

interface Row {
  t: number;
  real: number | null;
  forecast: number | null;
  generated: number | null;
  heating: number;
  cooling: number;
  supply: number;
  ret: number;
  boilers: number;
  gas: number;
  [structureKey: `kw_${string}`]: number;
}

function rowsOf(model: ModelResponse): Row[] {
  return model.outputs.map((o, i) => {
    const input = model.inputs[i];
    const previous = i > 0 ? model.inputs[i - 1].origin : input.origin;
    const row: Row = {
      t: o.t,
      real: null, forecast: null, generated: null,
      heating: o.heatingKbtuH,
      cooling: o.coolingKbtuH,
      supply: o.loopSupplyF,
      ret: o.loopReturnF,
      boilers: o.boilersFiring,
      gas: o.gasThermsH,
    };
    row[input.origin] = input.outdoorF;
    // Where the origin changes, the earlier line runs up to this point so the two meet.
    if (previous !== input.origin) row[previous] = input.outdoorF;
    for (const s of model.structures) row[`kw_${s.id}`] = o.structures[s.id]?.electricKw ?? 0;
    row.kw_plant = o.plantKw;
    return row;
  });
}

function TimeAxis({ from, to }: { from: number; to: number }) {
  return <XAxis dataKey="t" type="number" scale="time" domain={[from, to]} tickFormatter={dayHour} {...AXIS} minTickGap={56} />;
}

function nowLine(now: number) {
  return <ReferenceLine x={now} stroke="#6b7280" strokeDasharray="2 3" label={{ value: 'now', position: 'insideTopRight', fill: '#9ca3af', fontSize: 10 }} />;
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
      <div className="h-36 w-full">{children}</div>
      {caption && <p className="mt-1 text-[11px] leading-snug text-gray-500">{caption}</p>}
    </section>
  );
}

function Swatch({ color, dash, label }: { color: string; dash?: string; label: string }) {
  return (
    <span className="inline-flex items-center gap-1 whitespace-nowrap">
      <svg width="16" height="6" aria-hidden="true"><line x1="0" y1="3" x2="16" y2="3" stroke={color} strokeWidth="2" strokeDasharray={dash} /></svg>
      {label}
    </span>
  );
}

function Tile({ label, value, sub, mark, testId }: { label: string; value: string; sub: string; mark: ReactNode; testId?: string }) {
  return (
    <div data-testid={testId} className="min-w-0 rounded-lg border border-gray-800 bg-[#111118] p-3">
      <div className="mb-1 flex items-center gap-1.5">
        {mark}
        <span className="truncate text-xs font-medium text-gray-200">{label}</span>
      </div>
      <div className="truncate text-sm font-semibold tabular-nums text-gray-100">{value}</div>
      <div className="truncate text-[11px] text-gray-500" title={sub}>{sub}</div>
    </div>
  );
}

function nowIndex(model: ModelResponse): number {
  const i = model.outputs.findIndex((o) => o.t >= model.nowMs);
  return i === -1 ? model.outputs.length - 1 : i;
}

function signed(pct: number): string {
  return `${pct >= 0 ? '+' : '−'}${Math.abs(pct).toFixed(0)}%`;
}

// ─── dashboard: plant model ──────────────────────────────────────────────────

/**
 * What the plant is doing according to the behaviour model, past and forecast:
 * the outdoor temperature that drives it (real where published) and the
 * modelled loads, loop, boilers, gas and electric demand.
 */
export function PlantModel({ model }: { model: ModelResponse }) {
  const rows = useMemo(() => rowsOf(model), [model]);
  if (rows.length === 0) return null;
  const from = rows[0].t;
  const to = rows[rows.length - 1].t;
  const now = model.nowMs;
  const at = nowIndex(model);
  const out = model.outputs[at];
  const input = model.inputs[at];
  const flask = <OriginIcon origin="test" detail={model.outputDetail} />;
  const { real, forecast, generated } = model.weather.points;
  const heatingNow = out.heatingKbtuH >= out.coolingKbtuH;
  const v = model.validation;
  const stack = [...model.structures.map((s) => ({ key: `kw_${s.id}` as const, name: shortName(s.name) })), { key: 'kw_plant' as const, name: 'Loop pumps and fans' }];
  const tooltipLabel = (t: unknown) => dayClock(Number(t));

  return (
    <div data-testid="plant-model" data-weather={model.weather.status} className="mb-6">
      <h2 className="mb-1 flex flex-wrap items-center gap-x-1.5 gap-y-0.5 text-xs font-semibold uppercase tracking-wider text-gray-500">
        Plant model {flask}
        <span className="font-normal normal-case tracking-normal text-gray-500">· last {model.hours} h and next {model.hours} h</span>
        <ModelWeatherFreshness buildingId={model.buildingId} usesRealWeather={real > 0} className="font-normal normal-case tracking-normal" />
      </h2>
      <p data-testid="plant-model-origin" className="mb-2 text-[11px] leading-snug text-gray-500">
        How the heat-pump loop, boilers and electric demand should behave in this weather. {model.weather.detail} Everything else here is {model.outputDetail}, with generated schedules of use — it is not measured at the building.
      </p>

      <div className="mb-3 grid grid-cols-2 gap-3 md:grid-cols-3 xl:grid-cols-5">
        <Tile
          testId="model-tile-outdoor"
          label="Outdoor air (input)"
          mark={input.origin === 'generated'
            ? <OriginIcon origin="test" detail="generated Seattle climate profile" />
            : <OriginIcon origin="real" detail={input.origin === 'forecast' ? 'forecast, National Weather Service' : 'observed, National Weather Service'} />}
          value={`${Math.round(input.outdoorF)}°F`}
          sub={input.origin === 'real' ? 'observed' : input.origin === 'forecast' ? 'forecast' : 'generated climate profile'}
        />
        <Tile
          label={heatingNow ? 'Heating load' : 'Cooling load'}
          mark={flask}
          value={`${int(heatingNow ? out.heatingKbtuH : out.coolingKbtuH)} kBtu/h`}
          sub={heatingNow ? `cooling ${int(out.coolingKbtuH)} kBtu/h` : `heating ${int(out.heatingKbtuH)} kBtu/h`}
        />
        <Tile
          label="Condenser loop"
          mark={flask}
          value={`${out.loopSupplyF.toFixed(1)}°F supply`}
          sub={`return ${out.loopReturnF.toFixed(1)}°F · held ${model.plant.loopLowF}–${model.plant.loopHighF}°F`}
        />
        <Tile
          testId="model-tile-boilers"
          label="Boilers firing"
          mark={flask}
          value={`${out.boilersFiring} of ${model.plant.boilerCount}`}
          sub={out.heatRejectedKbtuH > 0 ? `rejecting ${int(out.heatRejectedKbtuH)} kBtu/h` : `gas ${out.gasThermsH.toFixed(1)} therms/h incl. hot water`}
        />
        <Tile
          label="Electric demand"
          mark={flask}
          value={`${int(out.electricKw)} kW`}
          sub="all structures and plant"
        />
      </div>

      <div className="grid grid-cols-1 gap-3 md:grid-cols-2 xl:grid-cols-3">
        <Card
          testId="model-chart-outdoor"
          title="Outdoor temperature — input"
          unit="°F"
          marks={<>
            {real + forecast > 0 && <OriginIcon origin="real" detail="observed and forecast, National Weather Service" />}
            {generated > 0 && <OriginIcon origin="test" detail="generated Seattle climate profile where no real value exists" />}
          </>}
          caption={<span className="flex flex-wrap gap-x-3 gap-y-0.5">
            {real > 0 && <Swatch color={PRIMARY} label="observed" />}
            {forecast > 0 && <Swatch color={PRIMARY} dash="5 4" label="forecast" />}
            {generated > 0 && <Swatch color={SECONDARY} dash="1 3" label="generated (no real value)" />}
          </span>}
        >
          <ResponsiveContainer width="100%" height="100%" minWidth={0}>
            <LineChart data={rows} syncId={SYNC} margin={{ top: 8, right: 12, bottom: 0, left: -18 }}>
              <CartesianGrid strokeDasharray="3 3" stroke="#1f1f33" />
              <TimeAxis from={from} to={to} />
              <YAxis unit="°" domain={['auto', 'auto']} {...AXIS} />
              <Tooltip {...TOOLTIP} labelFormatter={tooltipLabel} formatter={(val, name) => [`${Number(val).toFixed(1)}°F`, name === 'real' ? 'Observed' : name === 'forecast' ? 'Forecast' : 'Generated']} />
              {nowLine(now)}
              <Line type="monotone" dataKey="real" stroke={PRIMARY} strokeWidth={2} dot={false} connectNulls={false} isAnimationActive={false} />
              <Line type="monotone" dataKey="forecast" stroke={PRIMARY} strokeWidth={2} strokeDasharray="5 4" dot={false} connectNulls={false} isAnimationActive={false} />
              <Line type="monotone" dataKey="generated" stroke={SECONDARY} strokeWidth={2} strokeDasharray="1 3" dot={false} connectNulls={false} isAnimationActive={false} />
            </LineChart>
          </ResponsiveContainer>
        </Card>

        <Card
          testId="model-chart-load"
          title="Heating and cooling load"
          unit="kBtu/h"
          marks={flask}
          caption={<span className="flex flex-wrap gap-x-3"><Swatch color={PRIMARY} label="heating" /><Swatch color={SECONDARY} label="cooling" /></span>}
        >
          <ResponsiveContainer width="100%" height="100%" minWidth={0}>
            <LineChart data={rows} syncId={SYNC} margin={{ top: 8, right: 12, bottom: 0, left: -18 }}>
              <CartesianGrid strokeDasharray="3 3" stroke="#1f1f33" />
              <TimeAxis from={from} to={to} />
              <YAxis domain={[0, 'auto']} tickFormatter={compact} {...AXIS} />
              <Tooltip {...TOOLTIP} labelFormatter={tooltipLabel} formatter={(val, name) => [`${int(Number(val))} kBtu/h`, name === 'heating' ? 'Heating' : 'Cooling']} />
              {nowLine(now)}
              <Line type="monotone" dataKey="heating" stroke={PRIMARY} strokeWidth={2} dot={false} isAnimationActive={false} />
              <Line type="monotone" dataKey="cooling" stroke={SECONDARY} strokeWidth={2} dot={false} isAnimationActive={false} />
            </LineChart>
          </ResponsiveContainer>
        </Card>

        <Card
          testId="model-chart-loop"
          title="Condenser loop temperature"
          unit="°F"
          marks={flask}
          caption={<span className="flex flex-wrap gap-x-3 gap-y-0.5">
            <Swatch color={PRIMARY} label="supply" /><Swatch color={SECONDARY} label="return" />
            <Swatch color="#6b7280" dash="4 3" label={`setpoints ${model.plant.loopLowF}° (boilers) and ${model.plant.loopHighF}° (rejection)`} />
          </span>}
        >
          <ResponsiveContainer width="100%" height="100%" minWidth={0}>
            <LineChart data={rows} syncId={SYNC} margin={{ top: 8, right: 12, bottom: 0, left: -18 }}>
              <CartesianGrid strokeDasharray="3 3" stroke="#1f1f33" />
              <TimeAxis from={from} to={to} />
              <YAxis unit="°" domain={[(min: number) => Math.floor((Math.min(min, model.plant.loopLowF) - 2) / 10) * 10, (max: number) => Math.ceil((Math.max(max, model.plant.loopHighF) + 2) / 10) * 10]} tickCount={5} {...AXIS} />
              <Tooltip {...TOOLTIP} labelFormatter={tooltipLabel} formatter={(val, name) => [`${Number(val).toFixed(1)}°F`, name === 'supply' ? 'Supply' : 'Return']} />
              <ReferenceLine y={model.plant.loopHighF} stroke="#6b7280" strokeDasharray="4 3" />
              <ReferenceLine y={model.plant.loopLowF} stroke="#6b7280" strokeDasharray="4 3" />
              {nowLine(now)}
              <Line type="monotone" dataKey="ret" stroke={SECONDARY} strokeWidth={2} dot={false} isAnimationActive={false} />
              <Line type="monotone" dataKey="supply" stroke={PRIMARY} strokeWidth={2} dot={false} isAnimationActive={false} />
            </LineChart>
          </ResponsiveContainer>
        </Card>

        <Card testId="model-chart-boilers" title="Boilers firing" unit={`of ${model.plant.boilerCount}`} marks={flask}>
          <ResponsiveContainer width="100%" height="100%" minWidth={0}>
            <LineChart data={rows} syncId={SYNC} margin={{ top: 8, right: 12, bottom: 0, left: -18 }}>
              <CartesianGrid strokeDasharray="3 3" stroke="#1f1f33" />
              <TimeAxis from={from} to={to} />
              <YAxis domain={[0, model.plant.boilerCount]} ticks={[0, 2, 4, 6, 8].filter((n) => n <= model.plant.boilerCount)} allowDecimals={false} {...AXIS} />
              <Tooltip {...TOOLTIP} labelFormatter={tooltipLabel} formatter={(val) => [`${val} of ${model.plant.boilerCount}`, 'Boilers firing']} />
              {nowLine(now)}
              <Line type="stepAfter" dataKey="boilers" stroke={PRIMARY} strokeWidth={2} dot={false} isAnimationActive={false} />
            </LineChart>
          </ResponsiveContainer>
        </Card>

        <Card testId="model-chart-gas" title="Gas use, boilers and hot water" unit="therms/h" marks={flask}>
          <ResponsiveContainer width="100%" height="100%" minWidth={0}>
            <LineChart data={rows} syncId={SYNC} margin={{ top: 8, right: 12, bottom: 0, left: -18 }}>
              <CartesianGrid strokeDasharray="3 3" stroke="#1f1f33" />
              <TimeAxis from={from} to={to} />
              <YAxis domain={[0, 'auto']} tickFormatter={compact} {...AXIS} />
              <Tooltip {...TOOLTIP} labelFormatter={tooltipLabel} formatter={(val) => [`${Number(val).toFixed(1)} therms/h`, 'Gas']} />
              {nowLine(now)}
              <Line type="monotone" dataKey="gas" stroke={PRIMARY} strokeWidth={2} dot={false} isAnimationActive={false} />
            </LineChart>
          </ResponsiveContainer>
        </Card>

        <Card
          testId="model-chart-electric"
          title="Electric demand by structure"
          unit="kW, stacked"
          marks={flask}
          caption={<span className="flex flex-wrap gap-x-3 gap-y-0.5">
            {stack.map((s, i) => (
              <span key={s.key} className="inline-flex items-center gap-1 whitespace-nowrap">
                <span className="inline-block h-2 w-2 rounded-sm" style={{ backgroundColor: STACK[i % STACK.length] }} aria-hidden="true" />
                {s.name}
              </span>
            ))}
          </span>}
        >
          <ResponsiveContainer width="100%" height="100%" minWidth={0}>
            <AreaChart data={rows} syncId={SYNC} margin={{ top: 8, right: 12, bottom: 0, left: -18 }}>
              <CartesianGrid strokeDasharray="3 3" stroke="#1f1f33" />
              <TimeAxis from={from} to={to} />
              <YAxis domain={[0, 'auto']} tickFormatter={compact} {...AXIS} />
              <Tooltip {...TOOLTIP} labelFormatter={tooltipLabel} formatter={(val, name) => [`${int(Number(val))} kW`, stack.find((s) => s.key === name)?.name ?? String(name)]} />
              {nowLine(now)}
              {stack.map((s, i) => (
                <Area key={s.key} type="monotone" dataKey={s.key} stackId="kw" stroke="#0a0a0f" strokeWidth={1} fill={STACK[i % STACK.length]} fillOpacity={0.85} isAnimationActive={false} />
              ))}
            </AreaChart>
          </ResponsiveContainer>
        </Card>
      </div>

      {/* The model's honesty check: a typical year against what the block reports. */}
      <div data-testid="model-validation" data-status={v.status} className="mt-3 rounded-lg border border-gray-800 bg-[#111118] p-3 text-xs text-gray-300">
        <div className="mb-1 font-medium text-gray-200">Model check against the reported year</div>
        {v.status === 'ok' ? (
          <ul className="space-y-0.5">
            {([
              ['Electricity', v.electricityKwh, (n: number) => `${(n / 1e6).toFixed(2)} GWh`],
              ['Natural gas', v.gasTherms, (n: number) => `${int(n)} therms`],
            ] as const).map(([label, line, fmt]) => line.reported !== null && line.differencePct !== null && (
              <li key={label} className="flex flex-wrap items-center gap-x-1.5 gap-y-0.5">
                <span className="w-full text-gray-400 sm:w-20">{label}</span>
                <span className="inline-flex items-center gap-1.5 whitespace-nowrap tabular-nums text-gray-100">
                  <OriginIcon origin="test" detail="modelled typical year on a generated Seattle climate" />
                  {fmt(line.model)} modelled
                </span>
                <span className="inline-flex items-center gap-1.5 whitespace-nowrap tabular-nums text-gray-100">
                  <span className="text-gray-500">vs</span>
                  <OriginIcon origin="real" detail={v.source?.name ?? 'reported to the city'} />
                  {fmt(line.reported)} reported for {v.reportedYear}
                </span>
                <span data-testid="model-validation-diff" className="tabular-nums text-gray-400">
                  ({signed(line.differencePct)}, {line.withinTolerance ? 'within' : 'outside'} the ±{v.tolerancePct}% expected of this model)
                </span>
              </li>
            ))}
          </ul>
        ) : (
          <p className="text-gray-400">The yearly energy report is not available right now, so the model cannot be checked against it.</p>
        )}
        <p className="mt-1.5 text-[11px] leading-snug text-gray-500">{v.caveats.join(' ')}</p>
      </div>

      <details data-testid="model-assumptions" className="mt-3 rounded-lg border border-gray-800 bg-[#111118] text-xs">
        <summary className="flex min-h-[44px] cursor-pointer items-center gap-1.5 px-3 text-gray-300 hover:text-white">
          <OriginIcon origin="test" detail="assumptions of the model, not measurements" />
          Assumptions behind the model ({model.assumptions.length})
        </summary>
        <div className="max-h-96 overflow-y-auto border-t border-gray-800 px-3 pb-3">
          {[...new Set(model.assumptions.map((a) => a.group))].map((group) => (
            <div key={group}>
              <h4 className="mb-1 mt-3 text-[10px] font-semibold uppercase tracking-wider text-gray-500">{group}</h4>
              <ul>
                {model.assumptions.filter((a) => a.group === group).map((a) => (
                  <li key={a.key} className="flex flex-wrap items-baseline gap-x-2 border-b border-gray-800/70 py-1 last:border-0">
                    <span className="min-w-0 flex-1 basis-40 text-gray-300">{a.label}</span>
                    <span className="whitespace-nowrap tabular-nums font-medium text-gray-100">{a.value.toLocaleString()} <span className="font-normal text-gray-400">{a.unit}</span></span>
                    <span className="w-full text-[11px] text-gray-500 sm:w-72 sm:text-right">{a.basisLabel}{a.note ? ` · ${a.note}` : ''}</span>
                  </li>
                ))}
              </ul>
            </div>
          ))}
        </div>
      </details>
    </div>
  );
}

// ─── 3D view: one modelled line for a structure ──────────────────────────────

/** The focused structure's modelled load and electric demand right now. */
export function StructureModelLine({ model, structureId }: { model: ModelResponse; structureId: string }) {
  const out = model.outputs[nowIndex(model)];
  const mine = out?.structures[structureId];
  if (!mine) return null;
  const heating = mine.heatingKbtuH >= mine.coolingKbtuH;
  const load = heating ? mine.heatingKbtuH : mine.coolingKbtuH;
  return (
    <div data-testid="structure-model-line" className="mt-1.5 rounded-md border border-gray-800 bg-[#0d0d14] p-2">
      <div className="mb-1 flex items-center gap-1.5 text-[10px] font-semibold uppercase tracking-wider text-gray-500">
        Modelled now <OriginIcon origin="test" detail={model.outputDetail} />
      </div>
      <div className="grid grid-cols-2 gap-x-3 gap-y-1 text-[11px]">
        <span className="inline-flex min-w-0 items-baseline gap-1.5">
          <span className="text-gray-500">{heating ? 'Heating' : 'Cooling'}</span>
          <span className="font-medium text-gray-100">{load > 0 ? `${int(load)} kBtu/h` : 'none'}</span>
        </span>
        <span className="inline-flex min-w-0 items-baseline gap-1.5">
          <span className="text-gray-500">Electric</span>
          <span className="font-medium text-gray-100">{int(mine.electricKw)} kW</span>
        </span>
      </div>
    </div>
  );
}

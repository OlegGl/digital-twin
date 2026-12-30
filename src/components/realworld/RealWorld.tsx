'use client';

import Link from 'next/link';
import type { ReactNode } from 'react';
import {
  Bar, BarChart, CartesianGrid, Line, LineChart, ReferenceLine, ResponsiveContainer, Tooltip, XAxis, YAxis,
} from 'recharts';
import type {
  EnergyData, Incident, IncidentCategory, IncidentData, OutageData, RealWorldResponse, SourceInfo, SourceResult, WeatherData,
} from '@/lib/realworld/types';

// ─── shared bits ─────────────────────────────────────────────────────────────

const AXIS = { stroke: '#3a3a4a', tick: { fontSize: 10, fill: '#8a8a9a' } } as const;
const SERIES = '#60a5fa';
const TOOLTIP = {
  contentStyle: { background: '#16161f', border: '1px solid #2a2a3a', borderRadius: 6, fontSize: 12 },
  labelStyle: { color: '#9ca3af' },
  itemStyle: { color: '#e5e7eb' },
} as const;

/** Marks a block as real, measured data — the rest of the twin is simulated. */
export function RealBadge({ className = '' }: { className?: string }) {
  return (
    <span
      data-testid="real-badge"
      className={`rounded border border-emerald-500/40 bg-emerald-500/10 px-1.5 py-0.5 text-[10px] font-semibold uppercase tracking-wide text-emerald-300 ${className}`}
    >
      Real data
    </span>
  );
}

const CATEGORY_LABEL: Record<IncidentCategory, string> = {
  'fire-alarm': 'Fire alarm',
  'elevator-rescue': 'Elevator rescue',
  gas: 'Gas odor',
  fire: 'Fire',
  other: 'Other',
};

/** Dispatch times are published as Seattle wall-clock time: show them as written. */
function incidentTime(time: string): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})/.exec(time);
  if (!m) return time;
  const month = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'][Number(m[2]) - 1];
  const hour = Number(m[4]);
  return `${month} ${Number(m[3])}, ${m[1]} · ${hour % 12 || 12}:${m[5]} ${hour < 12 ? 'AM' : 'PM'}`;
}

function clock(iso: string): string {
  return new Date(iso).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
}

function dayClock(iso: string): string {
  return new Date(iso).toLocaleString([], { weekday: 'short', hour: 'numeric' });
}

function Section<T>({
  title, result, testId, children, note,
}: {
  title: string;
  result: SourceResult<T>;
  testId: string;
  note?: ReactNode;
  children: (data: T) => ReactNode;
}) {
  return (
    <section data-testid={testId} data-status={result.status} className="rounded-lg border border-gray-800 bg-[#111118] p-3 sm:p-4">
      <div className="mb-3 flex flex-wrap items-center gap-x-2 gap-y-1">
        <h2 className="text-sm font-semibold text-white">{title}</h2>
        <RealBadge />
      </div>
      {result.status === 'ok' ? children(result.data) : (
        <p className="text-sm text-gray-400">
          This source is not answering right now ({result.error}). Nothing is shown in its place.
        </p>
      )}
      {note && <p className="mt-3 text-xs leading-relaxed text-gray-500">{note}</p>}
      <SourceLine source={result.source} fetchedAt={result.status === 'ok' ? result.fetchedAt : null} />
    </section>
  );
}

function SourceLine({ source, fetchedAt }: { source: SourceInfo; fetchedAt: string | null }) {
  return (
    <p className="mt-3 border-t border-gray-800 pt-2 text-[11px] text-gray-500">
      Source:{' '}
      <a href={source.url} target="_blank" rel="noreferrer" className="text-blue-300 hover:underline">{source.name}</a>
      {' · '}{source.cadence}
      {fetchedAt && <> · read {clock(fetchedAt)}</>}
    </p>
  );
}

// ─── weather ─────────────────────────────────────────────────────────────────

function WeatherBody({ data }: { data: WeatherData }) {
  // The latest observation marks "now": observed to its left, forecast to its right.
  const now = new Date(data.observedAt).getTime();
  const points = [
    ...data.history.map((p) => ({ t: new Date(p.time).getTime(), observed: p.tempF as number | null, forecast: null as number | null })),
    ...data.forecast.map((p) => ({ t: new Date(p.time).getTime(), observed: null as number | null, forecast: p.tempF as number | null })),
  ].sort((a, b) => a.t - b.t);
  return (
    <>
      <div className="mb-3 flex flex-wrap items-end gap-x-6 gap-y-2">
        <div>
          <div className="text-3xl font-semibold text-white" data-testid="real-weather-temp">
            {data.tempF === null ? '—' : `${Math.round(data.tempF)}°F`}
          </div>
          <div className="text-xs text-gray-400">{data.description || 'Outdoor air'} · observed {clock(data.observedAt)}</div>
        </div>
        <Stat label="Humidity" value={data.humidityPct === null ? '—' : `${data.humidityPct}%`} />
        <Stat label="Wind" value={data.windMph === null ? '—' : `${data.windMph} mph`} />
      </div>
      {data.alerts.map((a) => (
        <p key={a.headline} className="mb-2 rounded border border-amber-500/40 bg-amber-500/10 px-2 py-1.5 text-xs text-amber-100">
          <span className="font-semibold">{a.event}</span> — {a.headline}
        </p>
      ))}
      {points.length > 1 && (
        <div className="h-44">
          <ResponsiveContainer width="100%" height="100%" minWidth={0}>
            <LineChart data={points} margin={{ top: 8, right: 12, bottom: 0, left: -18 }}>
              <CartesianGrid strokeDasharray="3 3" stroke="#1f1f33" />
              <XAxis dataKey="t" type="number" scale="time" domain={['dataMin', 'dataMax']} tickFormatter={(t) => dayClock(new Date(t).toISOString())} {...AXIS} minTickGap={48} />
              <YAxis unit="°" domain={['auto', 'auto']} {...AXIS} />
              <Tooltip
                {...TOOLTIP}
                labelFormatter={(t) => new Date(Number(t)).toLocaleString([], { weekday: 'short', hour: 'numeric', minute: '2-digit' })}
                formatter={(v, name) => [`${Math.round(Number(v))}°F`, name === 'observed' ? 'Observed' : 'Forecast']}
              />
              <ReferenceLine x={now} stroke="#6b7280" strokeDasharray="2 3" label={{ value: 'now', position: 'insideTopRight', fill: '#9ca3af', fontSize: 10 }} />
              <Line type="monotone" dataKey="observed" stroke={SERIES} strokeWidth={2} dot={false} connectNulls={false} isAnimationActive={false} />
              <Line type="monotone" dataKey="forecast" stroke={SERIES} strokeWidth={2} strokeDasharray="5 4" dot={false} connectNulls={false} isAnimationActive={false} />
            </LineChart>
          </ResponsiveContainer>
        </div>
      )}
      <p className="mt-1 text-[11px] text-gray-500">Solid: observed outdoor temperature. Dashed: forecast for the next 24 hours.</p>
    </>
  );
}

function Stat({ label, value }: { label: string; value: string }) {
  return (
    <div>
      <div className="text-lg font-medium text-gray-100">{value}</div>
      <div className="text-[11px] uppercase tracking-wide text-gray-500">{label}</div>
    </div>
  );
}

// ─── incidents ───────────────────────────────────────────────────────────────

function IncidentRow({ incident }: { incident: Incident }) {
  return (
    <li data-testid="real-incident" className="flex flex-wrap items-baseline gap-x-3 gap-y-0.5 border-b border-gray-800/70 py-1.5 last:border-0">
      <span className="w-40 flex-shrink-0 text-xs tabular-nums text-gray-400">{incidentTime(incident.time)}</span>
      <span className="text-sm text-gray-100">{CATEGORY_LABEL[incident.category]}</span>
      <span className="text-xs text-gray-400">
        {incident.structureName ? `${incident.structureName} · ` : ''}{incident.address}
      </span>
      <span className="ml-auto text-[11px] text-gray-500">{incident.type}</span>
    </li>
  );
}

function IncidentsBody({ data }: { data: IncidentData }) {
  const order: IncidentCategory[] = ['fire-alarm', 'elevator-rescue', 'gas', 'fire', 'other'];
  return (
    <>
      <div className="mb-3 flex flex-wrap gap-x-6 gap-y-2">
        {order.filter((c) => data.counts[c] > 0 || c !== 'other').map((c) => (
          <Stat key={c} label={`${CATEGORY_LABEL[c]}s, 12 months`} value={String(data.counts[c])} />
        ))}
      </div>
      {data.items.length === 0 ? (
        <p className="text-sm text-gray-400">No fire department responses to the block in the last 12 months.</p>
      ) : (
        <ul className="max-h-72 overflow-y-auto pr-1">
          {data.items.map((i) => <IncidentRow key={i.id} incident={i} />)}
        </ul>
      )}
    </>
  );
}

// ─── outages ─────────────────────────────────────────────────────────────────

function OutagesBody({ data }: { data: OutageData }) {
  return (
    <>
      <p className="text-sm text-gray-100" data-testid="real-outage-summary">
        {data.nearby.length === 0
          ? `No power outage within ${data.radiusMiles} mile of the block.`
          : `${data.nearby.length} power ${data.nearby.length === 1 ? 'outage' : 'outages'} within ${data.radiusMiles} mile of the block.`}
      </p>
      <p className="mt-1 text-xs text-gray-400">
        City-wide right now: {data.total} {data.total === 1 ? 'outage' : 'outages'}, {data.customersAffected.toLocaleString()} {data.customersAffected === 1 ? 'customer' : 'customers'} affected.
      </p>
      {data.nearby.length > 0 && (
        <ul className="mt-2">
          {data.nearby.map((o) => (
            <li key={o.id} className="border-b border-gray-800/70 py-1.5 text-xs text-gray-300 last:border-0">
              {o.distanceMiles} mi away · {o.customers.toLocaleString()} customers · {o.status} · cause: {o.cause}
              {o.estimatedRestoration && <> · restoration est. {clock(o.estimatedRestoration)}</>}
            </li>
          ))}
        </ul>
      )}
    </>
  );
}

// ─── energy ──────────────────────────────────────────────────────────────────

function YearBars({ data, dataKey, unit, label }: { data: Array<Record<string, number | null>>; dataKey: string; unit: string; label: string }) {
  return (
    <div>
      <h3 className="mb-1 text-xs font-medium text-gray-300">{label}</h3>
      <div className="h-40">
        <ResponsiveContainer width="100%" height="100%" minWidth={0}>
          <BarChart data={data} margin={{ top: 4, right: 8, bottom: 0, left: -8 }} barCategoryGap="28%">
            <CartesianGrid strokeDasharray="3 3" stroke="#1f1f33" vertical={false} />
            <XAxis dataKey="year" {...AXIS} />
            <YAxis {...AXIS} tickFormatter={(v) => (Number(v) >= 1000 ? `${Math.round(Number(v) / 1000).toLocaleString()}k` : String(v))} />
            <Tooltip {...TOOLTIP} cursor={{ fill: '#ffffff0a' }} formatter={(v) => [`${Number(v).toLocaleString()} ${unit}`, label]} />
            <Bar dataKey={dataKey} fill={SERIES} radius={[4, 4, 0, 0]} isAnimationActive={false} />
          </BarChart>
        </ResponsiveContainer>
      </div>
    </div>
  );
}

function EnergyBody({ data }: { data: EnergyData }) {
  const latest = data.years[data.years.length - 1];
  const rows = data.years.map((y) => ({ year: y.year, kwh: y.electricityKwh, therms: y.gasTherms }));
  return (
    <>
      {latest && (
        <div className="mb-3 flex flex-wrap gap-x-6 gap-y-2">
          <Stat label={`Electricity, ${latest.year}`} value={latest.electricityKwh === null ? '—' : `${(latest.electricityKwh / 1e6).toFixed(2)} GWh`} />
          <Stat label="Natural gas" value={latest.gasTherms === null ? '—' : `${Math.round(latest.gasTherms).toLocaleString()} therms`} />
          <Stat label="Site energy use" value={latest.siteEui === null ? '—' : `${latest.siteEui} kBtu/sq ft`} />
          <Stat label="ENERGY STAR score" value={latest.energyStarScore === null ? '—' : String(latest.energyStarScore)} />
          <Stat label="Emissions" value={latest.ghgTons === null ? '—' : `${Math.round(latest.ghgTons).toLocaleString()} t CO₂e`} />
        </div>
      )}
      <div className="grid gap-4 md:grid-cols-2">
        <YearBars data={rows} dataKey="kwh" unit="kWh" label="Electricity per year (kWh)" />
        <YearBars data={rows} dataKey="therms" unit="therms" label="Natural gas per year (therms)" />
      </div>
    </>
  );
}

// ─── the page body ───────────────────────────────────────────────────────────

export function RealWorldSections({ data }: { data: RealWorldResponse }) {
  return (
    <div className="grid gap-4 lg:grid-cols-2">
      <Section title="Outdoor conditions" result={data.weather} testId="real-weather">
        {(d) => <WeatherBody data={d} />}
      </Section>
      <Section
        title="Fire department responses to the block"
        result={data.incidents}
        testId="real-incidents"
        note="Fire alarms, elevator rescues, gas odors and fires dispatched to the block's addresses, in Seattle time. Medical responses are left out on purpose."
      >
        {(d) => <IncidentsBody data={d} />}
      </Section>
      <Section
        title="Power grid"
        result={data.outages}
        testId="real-outages"
        note="Read from the feed behind the utility's public outage map. It is not a documented service and may stop working without notice."
      >
        {(d) => <OutagesBody data={d} />}
      </Section>
      <Section title="Earthquakes, last 30 days" result={data.earthquakes} testId="real-earthquakes">
        {(d) => d.items.length === 0 ? (
          <p className="text-sm text-gray-100">No magnitude 2+ earthquake within 150 km.</p>
        ) : (
          <ul>
            {d.items.slice(0, 6).map((q) => (
              <li key={q.id} className="flex flex-wrap items-baseline gap-x-3 border-b border-gray-800/70 py-1.5 text-xs last:border-0">
                <span className="text-sm font-medium text-gray-100">M {q.magnitude.toFixed(1)}</span>
                <span className="text-gray-300">{q.place}</span>
                <span className="text-gray-500">{q.distanceMiles} mi away · {new Date(q.time).toLocaleDateString([], { month: 'short', day: 'numeric' })}</span>
              </li>
            ))}
          </ul>
        )}
      </Section>
      <div className="lg:col-span-2">
        <Section
          title="Energy use reported to the city"
          result={data.energy}
          testId="real-energy"
          note="One yearly report covers the whole block; there is no split by tower. Reported electricity roughly halves between 2019 and 2021 while the score jumps, which looks like a change in which meters are reported rather than a real saving — read the totals with that in mind."
        >
          {(d) => <EnergyBody data={d} />}
        </Section>
      </div>
      <div className="lg:col-span-2">
        <Section
          title="Recent work on building systems"
          result={data.permits}
          testId="real-permits"
          note="City permits for elevators, boilers, refrigeration, mechanical, sprinkler and electrical work at the block's addresses."
        >
          {(d) => (
            <ul className="max-h-96 overflow-y-auto pr-1">
              {d.items.map((p) => (
                <li key={p.id} data-testid="real-permit" className="border-b border-gray-800/70 py-2 last:border-0">
                  <div className="flex flex-wrap items-baseline gap-x-3 gap-y-0.5">
                    <span className="w-24 flex-shrink-0 text-xs tabular-nums text-gray-400">{p.date}</span>
                    <span className="text-sm text-gray-100">{p.kind}</span>
                    <span className="text-xs text-gray-400">{p.address}{p.contractor ? ` · ${p.contractor}` : ''}</span>
                    <span className="ml-auto text-[11px] text-gray-500">{p.status}</span>
                  </div>
                  <p className="mt-0.5 text-xs leading-snug text-gray-400">
                    {p.description}
                    {p.url && <> · <a href={p.url} target="_blank" rel="noreferrer" className="text-blue-300 hover:underline">{p.id}</a></>}
                  </p>
                </li>
              ))}
            </ul>
          )}
        </Section>
      </div>
    </div>
  );
}

// ─── dashboard strip ─────────────────────────────────────────────────────────

function StripItem({ label, value, tone = 'normal' }: { label: string; value: string; tone?: 'normal' | 'attention' }) {
  return (
    <div className="min-w-0">
      <div className={`truncate text-sm font-medium ${tone === 'attention' ? 'text-amber-200' : 'text-gray-100'}`}>{value}</div>
      <div className="text-[10px] uppercase tracking-wide text-gray-500">{label}</div>
    </div>
  );
}

/** One line of real conditions for the dashboard, linking to the full page. */
export function RealWorldStrip({ data }: { data: RealWorldResponse }) {
  const weather = data.weather.status === 'ok' ? data.weather.data : null;
  const outages = data.outages.status === 'ok' ? data.outages.data : null;
  const incidents = data.incidents.status === 'ok' ? data.incidents.data : null;
  const last = incidents?.items[0] ?? null;
  return (
    <Link
      href="/realworld"
      data-testid="realworld-strip"
      className="mb-4 flex flex-wrap items-center gap-x-6 gap-y-2 rounded-lg border border-gray-800 bg-[#111118] px-3 py-2.5 transition-colors hover:border-gray-700 focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-400"
    >
      <RealBadge />
      <StripItem label="Outdoor air" value={weather?.tempF == null ? 'unavailable' : `${Math.round(weather.tempF)}°F${weather.description ? ` · ${weather.description}` : ''}`} />
      <StripItem
        label="Power grid nearby"
        value={outages ? (outages.nearby.length === 0 ? 'No outage' : `${outages.nearby.length} outage${outages.nearby.length === 1 ? '' : 's'} within ${outages.radiusMiles} mi`) : 'unavailable'}
        tone={outages && outages.nearby.length > 0 ? 'attention' : 'normal'}
      />
      <StripItem
        label="Last fire dept. response"
        value={incidents ? (last ? `${CATEGORY_LABEL[last.category]} · ${incidentTime(last.time).split(' · ')[0]}` : 'None in 12 months') : 'unavailable'}
      />
      <span className="ml-auto text-xs font-medium text-blue-300">Real-world data →</span>
    </Link>
  );
}

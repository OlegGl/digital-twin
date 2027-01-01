'use client';

import { useState, type ReactNode } from 'react';
import {
  Bar, BarChart, CartesianGrid, Line, LineChart, ReferenceLine, ResponsiveContainer, Tooltip, XAxis, YAxis,
} from 'recharts';
import type {
  EnergyData, Incident, IncidentCategory, IncidentData, OutageData, RealWorldResponse, SourceInfo, SourceResult, WeatherData,
} from '@/lib/realworld/types';
import { SensorType } from '@/types';
import { FeedFreshness } from '@/components/Freshness';
import { OriginIcon } from '@/components/DataOrigin';

// ─── shared bits ─────────────────────────────────────────────────────────────

const AXIS = { stroke: '#3a3a4a', tick: { fontSize: 10, fill: '#8a8a9a' } } as const;
const SERIES = '#60a5fa';
const TOOLTIP = {
  contentStyle: { background: '#16161f', border: '1px solid #2a2a3a', borderRadius: 6, fontSize: 12 },
  labelStyle: { color: '#9ca3af' },
  itemStyle: { color: '#e5e7eb' },
} as const;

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
        <OriginIcon origin="real" detail={result.source.name} />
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
      {data.records.length > 1 && latest && (
        <div className="mt-3 overflow-x-auto" data-testid="real-energy-records">
          <table className="w-full text-left text-xs text-gray-300">
            <caption className="mb-1 text-left font-medium">The city&apos;s records behind these totals, {latest.year}</caption>
            <thead className="text-gray-500">
              <tr><th className="py-1 pr-3 font-normal">Record</th><th className="py-1 pr-3 font-normal">Floor area</th><th className="py-1 pr-3 font-normal">Electricity</th><th className="py-1 pr-3 font-normal">Natural gas</th><th className="py-1 font-normal">ENERGY STAR</th></tr>
            </thead>
            <tbody>
              {data.records.map((r) => {
                const y = r.years.find((x) => x.year === latest.year);
                return (
                  <tr key={r.oseBuildingId} className="border-t border-white/5">
                    <td className="py-1 pr-3">{r.label} <span className="text-gray-500">· no. {r.oseBuildingId}</span></td>
                    <td className="py-1 pr-3">{r.floorAreaSqFt === null ? '—' : `${Math.round(r.floorAreaSqFt).toLocaleString()} sq ft`}</td>
                    <td className="py-1 pr-3">{y?.electricityKwh == null ? 'not reported' : `${(y.electricityKwh / 1e6).toFixed(2)} GWh`}</td>
                    <td className="py-1 pr-3">{y?.gasTherms == null ? 'not reported' : `${Math.round(y.gasTherms).toLocaleString()} therms`}</td>
                    <td className="py-1">{y?.energyStarScore == null ? '—' : y.energyStarScore}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </>
  );
}

// ─── full detail of one source ───────────────────────────────────────────────

export type RealTopic = 'weather' | 'outages' | 'incidents' | 'earthquakes' | 'energy' | 'permits';

function TopicDetail({ topic, data }: { topic: RealTopic; data: RealWorldResponse }) {
  switch (topic) {
    case 'weather':
      return (
        <Section title="Outdoor conditions" result={data.weather} testId="real-weather">
        {(d) => <WeatherBody data={d} />}
      </Section>
      );
    case 'incidents':
      return (
        <Section
        title="Fire department responses to the block"
        result={data.incidents}
        testId="real-incidents"
        note="Fire alarms, elevator rescues, gas odors and fires dispatched to the block's addresses, in Seattle time. Medical responses are left out on purpose."
      >
        {(d) => <IncidentsBody data={d} />}
      </Section>
      );
    case 'outages':
      return (
        <Section
        title="Power grid"
        result={data.outages}
        testId="real-outages"
        note="Read from the feed behind the utility's public outage map. It is not a documented service and may stop working without notice."
      >
        {(d) => <OutagesBody data={d} />}
      </Section>
      );
    case 'earthquakes':
      return (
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
      );
    case 'energy':
      return (
        <Section
          title="Energy use reported to the city"
          result={data.energy}
          testId="real-energy"
          note={data.energyNote}
        >
          {(d) => <EnergyBody data={d} />}
        </Section>
      );
    case 'permits':
      return (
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
      );
  }
}

// ─── one-line readings, shared by every view ─────────────────────────────────

interface Reading {
  value: string;
  sub: string;
  attention?: boolean;
}

const UNAVAILABLE: Reading = { value: 'Unavailable', sub: 'source not answering' };

function plural(n: number, word: string): string {
  return `${n.toLocaleString()} ${word}${n === 1 ? '' : 's'}`;
}

function latestEnergy(data: RealWorldResponse) {
  return data.energy.status === 'ok' ? data.energy.data.years[data.energy.data.years.length - 1] ?? null : null;
}

function reading(topic: RealTopic, data: RealWorldResponse): Reading {
  switch (topic) {
    case 'weather': {
      if (data.weather.status !== 'ok') return UNAVAILABLE;
      const w = data.weather.data;
      return {
        value: w.tempF === null ? '—' : `${Math.round(w.tempF)}°F`,
        sub: w.alerts.length > 0
          ? `Weather alert: ${w.alerts[0].event}`
          : [w.description, w.humidityPct === null ? null : `${w.humidityPct}% humidity`].filter(Boolean).join(' · ') || 'outdoor air',
        attention: w.alerts.length > 0,
      };
    }
    case 'outages': {
      if (data.outages.status !== 'ok') return UNAVAILABLE;
      const o = data.outages.data;
      return o.nearby.length === 0
        ? { value: 'No outage', sub: `within ${o.radiusMiles} mi · ${o.total} city-wide` }
        : { value: plural(o.nearby.length, 'outage'), sub: `within ${o.radiusMiles} mi · nearest ${o.nearby[0].distanceMiles} mi`, attention: true };
    }
    case 'incidents': {
      if (data.incidents.status !== 'ok') return UNAVAILABLE;
      const i = data.incidents.data;
      const last = i.items[0];
      return {
        value: plural(i.items.length, 'response'),
        sub: last ? `12 months · last ${incidentTime(last.time).split(',')[0]}: ${CATEGORY_LABEL[last.category].toLowerCase()}` : 'in the last 12 months',
      };
    }
    case 'earthquakes': {
      if (data.earthquakes.status !== 'ok') return UNAVAILABLE;
      const q = data.earthquakes.data.items;
      if (q.length === 0) return { value: 'None', sub: 'magnitude 2+ within 150 km, 30 days' };
      const top = [...q].sort((a, b) => b.magnitude - a.magnitude)[0];
      return { value: `M ${top.magnitude.toFixed(1)}`, sub: `strongest of ${q.length} in 30 days · ${top.distanceMiles} mi away` };
    }
    case 'energy': {
      if (data.energy.status !== 'ok') return UNAVAILABLE;
      const y = latestEnergy(data);
      if (!y || y.electricityKwh === null) return { value: '—', sub: 'no yearly report' };
      return { value: `${(y.electricityKwh / 1e6).toFixed(2)} GWh`, sub: `electricity reported for ${y.year}` };
    }
    case 'permits': {
      if (data.permits.status !== 'ok') return UNAVAILABLE;
      const p = data.permits.data.items;
      return p.length === 0 ? { value: 'None', sub: 'no recent permits' } : { value: plural(p.length, 'permit'), sub: `latest ${p[0].date} · ${p[0].kind}` };
    }
  }
}

const TOPICS: { topic: RealTopic; label: string }[] = [
  { topic: 'weather', label: 'Outdoor air' },
  { topic: 'outages', label: 'Power grid nearby' },
  { topic: 'incidents', label: 'Fire dept. responses' },
  { topic: 'earthquakes', label: 'Earthquakes' },
  { topic: 'energy', label: 'Energy reported' },
  { topic: 'permits', label: 'System work permits' },
];

// ─── dashboard: site conditions ──────────────────────────────────────────────

/**
 * Real conditions at and around the site, as tiles in the same shape as the
 * system tiles. A tile opens its full detail in place.
 */
export function SiteConditions({ data }: { data: RealWorldResponse }) {
  const [open, setOpen] = useState<RealTopic | null>(null);
  return (
    <div data-testid="site-conditions" className="mb-6">
      <h2 className="mb-2 flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wider text-gray-500">
        Site conditions <OriginIcon origin="real" detail="public sources" />
      </h2>
      <div className="grid grid-cols-2 gap-3 md:grid-cols-3 xl:grid-cols-6">
        {TOPICS.map(({ topic, label }) => {
          const r = reading(topic, data);
          const selected = open === topic;
          return (
            <button
              key={topic}
              type="button"
              data-testid={`real-tile-${topic}`}
              data-status={data[topic].status}
              aria-pressed={selected}
              onClick={() => setOpen(selected ? null : topic)}
              className={`min-h-[44px] rounded-lg border bg-[#111118] p-3 text-left transition-all hover:brightness-125 focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-400 ${
                r.attention ? 'border-amber-500/50' : 'border-gray-800'
              } ${selected ? 'ring-2 ring-blue-500' : ''}`}
            >
              <div className="mb-1 flex items-center gap-1.5">
                <OriginIcon origin="real" detail={data[topic].source.name} />
                <span className="truncate text-xs font-medium text-gray-200">{label}</span>
              </div>
              <div className={`truncate text-sm font-semibold tabular-nums ${r.attention ? 'text-amber-200' : 'text-gray-100'}`}>{r.value}</div>
              <div className="truncate text-[11px] text-gray-500" title={r.sub}>{r.sub}</div>
              <FeedFreshness data={data} topic={topic} className="mt-0.5" />
            </button>
          );
        })}
      </div>
      {open && (
        <div className="mt-3">
          <TopicDetail topic={open} data={data} />
        </div>
      )}
    </div>
  );
}

// ─── real context for one system (drill-downs, alerts) ───────────────────────

function ContextItem({ label, value, attention }: { label: string; value: string; attention?: boolean }) {
  return (
    <span className="inline-flex min-w-0 items-baseline gap-1.5">
      <span className="text-gray-500">{label}</span>
      <span className={`font-medium ${attention ? 'text-amber-200' : 'text-gray-100'}`}>{value}</span>
    </span>
  );
}

/** What the real world says that bears on one system. Null when nothing does. */
function systemFacts(type: SensorType | string, data: RealWorldResponse): { label: string; value: string; attention?: boolean }[] {
  const facts: { label: string; value: string; attention?: boolean }[] = [];
  const weather = () => {
    if (data.weather.status !== 'ok') return;
    const r = reading('weather', data);
    const w = data.weather.data;
    facts.push({ label: 'Outdoor air', value: `${r.value}${w.description ? `, ${w.description.toLowerCase()}` : ''}` });
    if (w.alerts.length > 0) facts.push({ label: 'Weather alert', value: w.alerts[0].event, attention: true });
  };
  const grid = () => {
    if (data.outages.status !== 'ok') return;
    const r = reading('outages', data);
    facts.push({ label: 'Power grid', value: `${r.value.toLowerCase()} within ${data.outages.data.radiusMiles} mi`, attention: r.attention });
  };
  const incidents = (category: IncidentCategory, label: string) => {
    if (data.incidents.status !== 'ok') return;
    facts.push({ label, value: `${data.incidents.data.counts[category]} in 12 months` });
  };
  const energy = latestEnergy(data);
  switch (type) {
    case SensorType.HVAC:
      weather();
      break;
    case SensorType.ELECTRICAL:
    case SensorType.LIGHTING:
      grid();
      if (energy?.electricityKwh != null) facts.push({ label: `Electricity, ${energy.year}`, value: `${(energy.electricityKwh / 1e6).toFixed(2)} GWh` });
      break;
    case SensorType.GAS:
      if (energy?.gasTherms != null) facts.push({ label: `Natural gas, ${energy.year}`, value: `${Math.round(energy.gasTherms).toLocaleString()} therms` });
      incidents('gas', 'Gas odor responses');
      break;
    case SensorType.FIRE:
      incidents('fire-alarm', 'Fire alarm responses');
      incidents('fire', 'Fires');
      break;
    case SensorType.ELEVATOR:
      incidents('elevator-rescue', 'Elevator rescues');
      grid();
      break;
    case SensorType.WATER:
      weather();
      break;
    default:
      break;
  }
  return facts;
}

export function SystemRealContext({ type, data, className = '' }: { type: SensorType | string; data: RealWorldResponse | null; className?: string }) {
  if (!data) return null;
  const facts = systemFacts(type, data);
  if (facts.length === 0) return null;
  return (
    <p data-testid="system-real-context" className={`flex flex-wrap items-baseline gap-x-4 gap-y-1 text-xs ${className}`}>
      <OriginIcon origin="real" detail="public sources" className="self-center" />
      {facts.map((f) => <ContextItem key={f.label} {...f} />)}
    </p>
  );
}

// ─── real context for the 3D view ────────────────────────────────────────────

/** Outdoor air and the grid in a few words, for a legend or a HUD corner. */
export function SiteLine({ data, className = '' }: { data: RealWorldResponse; className?: string }) {
  const w = reading('weather', data);
  const o = reading('outages', data);
  return (
    <p data-testid="site-line" className={`flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[11px] text-gray-300 ${className}`}>
      <OriginIcon origin="real" detail="public sources" />
      <span>Outdoor {w.value}</span>
      <span className="text-gray-600">·</span>
      <span className={o.attention ? 'text-amber-200' : ''}>{o.value === 'No outage' ? 'No power outage nearby' : `${o.value} nearby`}</span>
    </p>
  );
}

/** Real events tied to one structure of the twin: fire department responses to its address. */
export function StructureRealContext({ data, structureId }: { data: RealWorldResponse; structureId: string }) {
  const w = reading('weather', data);
  const o = reading('outages', data);
  const mine = data.incidents.status === 'ok' ? data.incidents.data.items.filter((i) => i.structureId === structureId) : null;
  return (
    <div data-testid="structure-real-context" className="rounded-md border border-gray-800 bg-[#0d0d14] p-2">
      <div className="mb-1 flex items-center gap-1.5 text-[10px] font-semibold uppercase tracking-wider text-gray-500">
        Around this structure <OriginIcon origin="real" detail="public sources" />
      </div>
      <div className="grid grid-cols-2 gap-x-3 gap-y-1 text-[11px]">
        <ContextItem label="Outdoor" value={w.value} attention={w.attention} />
        <ContextItem label="Grid" value={o.value} attention={o.attention} />
      </div>
      {mine && (
        <div className="mt-1.5 border-t border-gray-800 pt-1.5 text-[11px]">
          <div className="text-gray-300">
            {mine.length === 0 ? 'No fire dept. response to this address in 12 months.' : `${plural(mine.length, 'fire dept. response')} to this address in 12 months`}
          </div>
          {mine.slice(0, 3).map((i) => (
            <div key={i.id} className="truncate text-gray-500">
              {incidentTime(i.time).split(' · ')[0]} · {CATEGORY_LABEL[i.category]}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

'use client';

import { useEffect, useMemo, useState } from 'react';
import { OriginLegend } from '@/components/DataOrigin';
import { TermOrigin } from '@/components/costing/CostEstimate';
import { formatTerm } from '@/components/costing/format';
import { fetchRates, resetRateToDefault, saveRate } from '@/lib/costing/client';
import type { EstimateKind, Rate } from '@/lib/costing/types';

const FEED_LABEL: Record<EstimateKind, string> = {
  fault: 'cost of a fault',
  prediction: 'early warnings',
  whatif: 'simulation',
  summary: 'money summary',
};

const ORIGIN_TEXT: Record<Rate['origin'], string> = {
  generated: 'Demo estimate',
  configured: 'Configured',
  real: 'Published rate',
};

const field =
  'h-10 w-full rounded-md border border-gray-700 bg-[#0a0a14] px-2 text-sm tabular-nums text-gray-100 focus:border-blue-500 focus:outline-none focus:ring-1 focus:ring-blue-500';
const button =
  'inline-flex min-h-[36px] items-center justify-center rounded-md px-3 text-xs font-medium focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-400 disabled:cursor-not-allowed disabled:opacity-50';

const isLink = (s: string | null | undefined): s is string => !!s && /^https?:\/\//.test(s);

function RateRow({ rate, onSaved }: { rate: Rate; onSaved: (r: Rate) => void }) {
  const [editing, setEditing] = useState(false);
  const [low, setLow] = useState('');
  const [value, setValue] = useState('');
  const [high, setHigh] = useState('');
  const [published, setPublished] = useState(false);
  const [reference, setReference] = useState('');
  const [notes, setNotes] = useState('');
  const [effective, setEffective] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const open = () => {
    setLow(String(rate.low));
    setValue(String(rate.value));
    setHigh(String(rate.high));
    setPublished(rate.origin === 'real');
    setReference(rate.reference ?? '');
    setNotes(rate.notes ?? '');
    setEffective(rate.effectiveFrom ? rate.effectiveFrom.slice(0, 10) : '');
    setError(null);
    setEditing(true);
  };

  const run = async (work: () => Promise<Rate>) => {
    setBusy(true);
    setError(null);
    try {
      onSaved(await work());
      setEditing(false);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not save');
    } finally {
      setBusy(false);
    }
  };

  const save = () => {
    const [l, v, h] = [Number(low), Number(value), Number(high)];
    if (![l, v, h].every((x) => Number.isFinite(x)) || low === '' || value === '' || high === '') return setError('Enter three numbers');
    if (!(l <= v && v <= h)) return setError('Enter low ≤ expected ≤ high');
    if (published && !reference.trim()) return setError('A published rate needs its source (a link or the name of the schedule)');
    void run(() => saveRate(rate.source, {
      key: rate.key, low: l, value: v, high: h, origin: published ? 'real' : 'configured',
      reference: reference.trim() || null, notes: notes.trim() || null,
      ...(rate.source === 'tariff' ? { effectiveFrom: effective ? new Date(`${effective}T00:00:00Z`).toISOString() : null } : {}),
    }));
  };

  const term = { label: rate.label, low: rate.low, expected: rate.value, high: rate.high, unit: rate.unit, origin: rate.origin };
  return (
    <li id={rate.key} data-testid="rate-row" data-key={rate.key} data-origin={rate.origin} className="scroll-mt-4 py-3">
      <div className="flex flex-col gap-2 sm:flex-row sm:items-start sm:justify-between sm:gap-4">
        <div className="min-w-0 sm:flex-1">
          <p className="flex flex-wrap items-center gap-x-2 gap-y-1 text-sm font-medium text-gray-100">
            {rate.label}
            <span className="inline-flex items-center gap-1 text-[11px] font-normal text-gray-400" data-testid="rate-origin">
              <TermOrigin origin={rate.origin} /> {ORIGIN_TEXT[rate.origin]}
            </span>
          </p>
          {rate.notes && <p className="mt-1 text-xs leading-snug text-gray-400">{rate.notes}</p>}
          <p className="mt-1 text-[11px] leading-snug text-gray-500">
            {rate.reference && (
              <>
                Source:{' '}
                {isLink(rate.reference)
                  ? <a href={rate.reference} target="_blank" rel="noreferrer" className="text-blue-400 hover:text-blue-300">{rate.reference.replace(/^https?:\/\//, '').slice(0, 60)}</a>
                  : rate.reference}
                {rate.origin === 'generated' && ' — where to check it; the figure here was not read from it'}
                {rate.effectiveFrom && ` · effective ${rate.effectiveFrom.slice(0, 10)}`}
                {' · '}
              </>
            )}
            Feeds: {rate.feeds.length ? rate.feeds.map((f) => FEED_LABEL[f]).join(', ') : 'nothing yet'}
          </p>
        </div>
        <div className="flex flex-shrink-0 items-center justify-between gap-3 sm:justify-end">
          <span data-testid="rate-value-text" className="text-sm tabular-nums text-gray-100">{formatTerm(term)}</span>
          {!editing && (
            <button type="button" data-testid="rate-edit" onClick={open} className={`${button} border border-gray-700 text-gray-200 hover:border-gray-500`}>
              Edit
            </button>
          )}
        </div>
      </div>

      {editing && (
        <div data-testid="rate-form" className="mt-3 rounded-md border border-gray-800 bg-[#0a0a14] p-3">
          <div className="grid grid-cols-3 gap-2">
            {([['Low', low, setLow, 'rate-low'], ['Expected', value, setValue, 'rate-value'], ['High', high, setHigh, 'rate-high']] as const).map(([label, v, set, id]) => (
              <label key={id} className="text-[11px] text-gray-400">
                {label} <span className="text-gray-600">({rate.unit})</span>
                <input data-testid={id} type="number" inputMode="decimal" step="any" min={0} value={v} onChange={(e) => set(e.target.value)} className={`${field} mt-1`} />
              </label>
            ))}
          </div>
          <label className="mt-3 flex items-start gap-2 text-xs text-gray-300">
            <input data-testid="rate-published" type="checkbox" checked={published} onChange={(e) => setPublished(e.target.checked)} className="mt-0.5 h-4 w-4 accent-blue-500" />
            <span>This is a published figure I have read from its source (marked as real data). Otherwise it is saved as configured by you.</span>
          </label>
          <div className="mt-3 grid grid-cols-1 gap-2 sm:grid-cols-2">
            <label className="text-[11px] text-gray-400">
              Source (link, or the name of the schedule or quote)
              <input data-testid="rate-reference" type="text" value={reference} onChange={(e) => setReference(e.target.value)} className={`${field} mt-1 tabular-nums`} />
            </label>
            {rate.source === 'tariff' && (
              <label className="text-[11px] text-gray-400">
                Effective from
                <input data-testid="rate-effective" type="date" value={effective} onChange={(e) => setEffective(e.target.value)} className={`${field} mt-1`} />
              </label>
            )}
          </div>
          <label className="mt-2 block text-[11px] text-gray-400">
            Notes
            <textarea data-testid="rate-notes" rows={2} value={notes} onChange={(e) => setNotes(e.target.value)} className="mt-1 w-full rounded-md border border-gray-700 bg-[#0a0a14] px-2 py-1.5 text-sm text-gray-100 focus:border-blue-500 focus:outline-none focus:ring-1 focus:ring-blue-500" />
          </label>
          {error && <p role="alert" data-testid="rate-error" className="mt-2 rounded-md border border-red-500/40 bg-red-500/10 px-3 py-2 text-xs text-red-200">{error}</p>}
          <div className="mt-3 flex flex-wrap items-center gap-2">
            <button type="button" data-testid="rate-save" disabled={busy} onClick={save} className={`${button} bg-blue-600 text-white hover:bg-blue-500`}>Save</button>
            <button type="button" data-testid="rate-cancel" disabled={busy} onClick={() => setEditing(false)} className={`${button} border border-gray-700 text-gray-300 hover:border-gray-500`}>Cancel</button>
            <button
              type="button" data-testid="rate-reset" disabled={busy || rate.isDefault} onClick={() => void run(() => resetRateToDefault(rate.source, rate.key))}
              title={rate.isDefault ? 'Already the demo default' : 'Put the demo default back'}
              className={`${button} ml-auto border border-gray-700 text-gray-300 hover:border-gray-500`}
            >
              Reset to demo default
            </button>
          </div>
        </div>
      )}
    </li>
  );
}

export default function CostsAdmin() {
  const [rates, setRates] = useState<Rate[] | null>(null);
  const [degraded, setDegraded] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let live = true;
    fetchRates().then(
      (r) => {
        if (!live) return;
        setRates([...r.tariffs, ...r.assumptions]);
        setDegraded(r.degraded ?? null);
      },
      (err: unknown) => live && setError(err instanceof Error ? err.message : 'Could not load'),
    );
    return () => {
      live = false;
    };
  }, []);

  const groups = useMemo(() => {
    const out = new Map<string, Rate[]>();
    for (const r of rates ?? []) out.set(r.group, [...(out.get(r.group) ?? []), r]);
    return [...out];
  }, [rates]);
  const demo = (rates ?? []).filter((r) => r.origin === 'generated').length;

  const onSaved = (saved: Rate) => setRates((list) => (list ?? []).map((r) => (r.key === saved.key ? saved : r)));

  if (error) {
    return <p role="alert" data-testid="admin-costs-error" className="rounded-lg border border-red-500/40 bg-red-500/10 p-4 text-sm text-red-200">Tariffs and assumptions could not be loaded. {error}</p>;
  }
  if (!rates) return <p className="text-sm text-gray-500">Loading tariffs and assumptions…</p>;

  return (
    <div data-testid="admin-costs" className="mx-auto max-w-5xl space-y-5">
      <div>
        <h2 className="text-lg font-semibold text-gray-100">Costs &amp; tariffs</h2>
        <p className="mt-1 max-w-3xl text-sm leading-relaxed text-gray-400">
          Every dollar estimate is a quantity × one of these rates, shown as a range. Each rate has a low, an expected and a high value, and says where it comes from.
          Replace the demo estimates with your own figures: a changed value is marked as configured, or as real when you give its published source.
        </p>
        <p data-testid="admin-costs-count" className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-gray-400">
          <span>{rates.length} rates · {demo} still demo estimates</span>
          <OriginLegend />
        </p>
        {degraded && <p data-testid="admin-costs-degraded" className="mt-2 rounded-md border border-gray-700 px-3 py-2 text-xs text-gray-300">{degraded} Changes cannot be saved right now.</p>}
      </div>
      {groups.map(([group, list]) => (
        <section key={group} data-testid="rate-group" data-group={group} className="rounded-lg border border-gray-800 bg-[#111118] px-4 py-2">
          <h3 className="pt-2 text-xs font-semibold uppercase tracking-wider text-gray-400">{group}</h3>
          <ul className="divide-y divide-gray-800/70">
            {list.map((r) => <RateRow key={r.key} rate={r} onSaved={onSaved} />)}
          </ul>
        </section>
      ))}
    </div>
  );
}

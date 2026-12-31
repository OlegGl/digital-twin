'use client';

import Link from 'next/link';
import { useState, type ReactNode } from 'react';
import { OriginIcon } from '@/components/DataOrigin';
import { useCostSummary } from '@/lib/costing/client';
import type { CostSummary } from '@/lib/costing/summary';
import type { Range } from '@/lib/costing/types';
import type { Money } from '@/lib/platform';
import { TermOrigin } from './CostEstimate';
import { formatCompactAmount, formatCompactMoney, formatCompactRange, formatNumber, formatTerm } from './format';

const PERIODS = [7, 30, 90] as const;

function Tile({ testId, label, money, mark, sub }: { testId: string; label: string; money: Money | null; mark: ReactNode; sub: ReactNode }) {
  return (
    <div data-testid={testId} className="min-w-0 rounded-lg border border-gray-800 bg-[#111118] p-3">
      <p className="flex items-center gap-1.5 text-xs font-medium text-gray-200">{mark}{label}</p>
      {money ? (
        <p className="mt-1 text-base font-semibold tabular-nums leading-tight text-gray-100">
          {formatCompactRange(money)}
          <span className="block text-[11px] font-normal text-gray-400">expected {formatCompactAmount(money.expected)}</span>
        </p>
      ) : (
        <p className="mt-1 text-sm text-gray-400">Not available</p>
      )}
      <p className="mt-1.5 text-[11px] leading-snug text-gray-500">{sub}</p>
    </div>
  );
}

const flask = (detail: string) => <OriginIcon origin="test" detail={detail} />;
const tonnesText = (r: Range) => (formatNumber(r.low) === formatNumber(r.high) ? `${formatNumber(r.expected)} t` : `${formatNumber(r.low)}–${formatNumber(r.high)} t (expected ${formatNumber(r.expected)})`);

function Details({ summary, canEdit }: { summary: CostSummary; canEdit: boolean }) {
  const e = summary.energy;
  return (
    <div data-testid="money-details" className="mt-3 space-y-3 rounded-lg border border-gray-800 bg-[#0a0a14] p-3 text-xs text-gray-300">
      <div>
        <h3 className="text-[11px] font-semibold uppercase tracking-wider text-gray-500">Faults in the period</h3>
        {summary.faults.items.length === 0 ? (
          <p className="mt-1 text-gray-400">None.</p>
        ) : (
          <ul className="mt-1 divide-y divide-gray-800/70">
            {summary.faults.items.slice(0, 12).map((f) => (
              <li key={f.alertId} className="flex items-baseline justify-between gap-3 py-1.5">
                <Link href={`/alerts?alert=${encodeURIComponent(f.alertId)}`} className="min-w-0 text-gray-200 hover:text-white">
                  {f.title} <span className="text-gray-500">· {f.accruing ? 'still present' : f.resolved ? 'resolved' : 'cleared'}</span>
                </Link>
                <span className="flex-shrink-0 tabular-nums text-gray-100">{formatCompactMoney(f.money)}</span>
              </li>
            ))}
          </ul>
        )}
      </div>
      <div>
        <h3 className="text-[11px] font-semibold uppercase tracking-wider text-gray-500">How these are worked out</h3>
        <ul className="mt-1 list-disc space-y-0.5 pl-4 leading-snug text-gray-400">
          <li>Cost of faults: each fault’s energy and water waste, business impact and call-out — open an alert for its breakdown.</li>
          <li>{summary.avoided.method}</li>
          {e && <li>{e.method}</li>}
          {e?.limits.map((l) => <li key={l}>{l}</li>)}
          <li>
            Emissions over the period{e ? '' : ' are not available without the energy comparison'}
            {summary.emissions.actualTonnes && <>: reported energy {tonnesText(summary.emissions.actualTonnes)} CO₂e</>}
            {summary.emissions.expectedTonnes && <>, modelled {tonnesText(summary.emissions.expectedTonnes)} CO₂e</>}. {summary.emissions.note}
            {summary.emissions.carbonCost && <> Carbon cost: {formatCompactMoney(summary.emissions.carbonCost)}.</>}
          </li>
        </ul>
      </div>
      <div data-testid="money-upside">
        <h3 className="text-[11px] font-semibold uppercase tracking-wider text-gray-500">Possible upside — not included in any total</h3>
        <ul className="mt-1 space-y-1">
          {summary.upside.map((u) => (
            <li key={u.id} className="leading-snug"><span className="text-gray-200">{u.label}.</span> <span className="text-gray-400">{u.detail}</span></li>
          ))}
        </ul>
      </div>
      <div data-testid="money-assumptions">
        <h3 className="flex flex-wrap items-baseline justify-between gap-2 text-[11px] font-semibold uppercase tracking-wider text-gray-500">
          Assumptions used
          {canEdit
            ? <Link href="/admin/costs" className="font-normal normal-case tracking-normal text-blue-400 hover:text-blue-300">Edit in Admin → Costs &amp; tariffs</Link>
            : <span className="font-normal normal-case tracking-normal">Set by your administrator</span>}
        </h3>
        <ul className="mt-1 grid grid-cols-1 gap-x-4 gap-y-1 sm:grid-cols-2">
          {summary.assumptionsUsed.map((r) => (
            <li key={r.key} className="flex items-baseline justify-between gap-2">
              <span className="min-w-0 text-gray-400">{r.label}</span>
              <span className="flex flex-shrink-0 items-baseline gap-1 tabular-nums text-gray-200">
                {formatTerm({ label: r.label, low: r.low, expected: r.value, high: r.high, unit: r.unit, origin: r.origin })}
                <span className="self-center"><TermOrigin origin={r.origin} /></span>
              </span>
            </li>
          ))}
        </ul>
      </div>
    </div>
  );
}

/**
 * The dashboard's money block: this period's cost of faults, the estimated
 * avoided cost, and modelled against reported energy cost. Every figure is a
 * range; the method and the assumptions are one click away. Renders nothing
 * for a user who may not see financial figures.
 */
export default function MoneySummary({ buildingId, refreshKey = '', className = '' }: { buildingId: string | null | undefined; refreshKey?: string; className?: string }) {
  const [days, setDays] = useState<(typeof PERIODS)[number]>(30);
  const [open, setOpen] = useState(false);
  const { data, allowed, canEdit, error } = useCostSummary(buildingId, days, refreshKey);
  if (!allowed) return null;
  const e = data?.energy ?? null;
  const demo = data ? data.mark === 'generated' : true;
  return (
    <section data-testid="money-summary" data-loaded={!!data} aria-label="Money" className={className}>
      <div className="mb-2 flex flex-wrap items-center gap-x-3 gap-y-1">
        <h2 className="flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wider text-gray-500">
          Money {demo && flask('these figures include demo estimates — open the details to see the assumptions')}
          <span className="font-normal normal-case tracking-normal text-gray-600">· estimates, shown as ranges</span>
        </h2>
        <div className="ml-auto flex items-center gap-1" role="group" aria-label="Period">
          {PERIODS.map((p) => (
            <button
              key={p} type="button" data-testid={`money-period-${p}`} aria-pressed={days === p} onClick={() => setDays(p)}
              className={`min-h-[28px] rounded-md border px-2 text-[11px] font-medium focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-400 ${
                days === p ? 'border-blue-500/60 bg-blue-600/15 text-gray-100' : 'border-gray-700 text-gray-400 hover:text-gray-200'
              }`}
            >
              {p} days
            </button>
          ))}
        </div>
      </div>
      {!data ? (
        <p className="text-xs text-gray-500">{error ? 'The money summary is unavailable right now.' : 'Working out the figures…'}</p>
      ) : (
        <>
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
            <Tile
              testId="money-fault-cost" label="Cost of faults" money={data.faults.money} mark={flask('cost assumptions are demo estimates unless configured')}
              sub={<>{data.faults.count} fault{data.faults.count === 1 ? '' : 's'} in the last {data.days} days{data.faults.active > 0 && <> · {data.faults.active} still present, adding {formatCompactMoney(data.faults.perDay)} a day</>}</>}
            />
            <Tile
              testId="money-avoided" label="Avoided cost (estimate)" money={data.avoided.money} mark={flask('an estimate of what did not happen — not a measured saving')}
              sub={<>{data.avoided.count} fault{data.avoided.count === 1 ? '' : 's'} cleared or resolved. What they would have added had they run on unnoticed.</>}
            />
            <Tile
              testId="money-energy" label={`Energy: reported minus modelled, ${data.days} days`} money={e?.difference ?? null}
              mark={<><OriginIcon origin="real" detail="reported energy is the city’s published record" />{flask('the modelled side and the tariffs are demo estimates')}</>}
              sub={e?.actual.cost && e.expected.cost
                ? <>Reported {e.reportedYear} pro rata {formatCompactMoney(e.actual.cost)}; modelled {formatCompactMoney(e.expected.cost)}. Not a metered saving.</>
                : <>Needs a behaviour model and a reported year.</>}
            />
          </div>
          <p className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] text-gray-500">
            <span>Insurance credits, environmental credits and any carbon price are possible upside and are not included.</span>
            <button
              type="button" data-testid="money-details-toggle" aria-expanded={open} onClick={() => setOpen((v) => !v)}
              className="min-h-[28px] rounded-md border border-gray-700 px-2 font-medium text-gray-300 hover:border-gray-500 hover:text-white focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-400"
            >
              {open ? 'Hide details' : 'How are these worked out?'}
            </button>
          </p>
          {data.degraded && <p className="mt-1 text-[11px] text-gray-500">{data.degraded}</p>}
          {open && <Details summary={data} canEdit={canEdit} />}
        </>
      )}
    </section>
  );
}

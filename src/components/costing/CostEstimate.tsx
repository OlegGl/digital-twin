'use client';

import Link from 'next/link';
import { useId, useState, type ReactNode } from 'react';
import { OriginIcon } from '@/components/DataOrigin';
import { COST_GROUP_LABEL, type CostEstimate as Estimate, type CostGroup, type CostLine, type CostTerm, type Rate } from '@/lib/costing/types';
import { originMark, type ValueOrigin } from '@/lib/platform';
import { formatCompactAmount, formatCompactMoney, formatCompactRange, formatPercent, formatTerm, plainSavingRange } from './format';

/**
 * The marks of a figure: the violet flask as soon as one input is a demo
 * estimate, the green plug when a real reading or a published rate is in it.
 * A value an administrator configured carries no mark.
 */
export function EstimateMarks({ origins, className = '' }: { origins: Record<ValueOrigin, number>; className?: string }) {
  return (
    <span className={`inline-flex items-center gap-1 ${className}`} data-testid="cost-marks" data-includes-demo={origins.generated > 0}>
      {origins.generated > 0 && <OriginIcon origin="test" detail="this figure includes demo estimates — open the breakdown to see which" />}
      {origins.real > 0 && <OriginIcon origin="real" detail="this figure uses real readings or a published rate" />}
    </span>
  );
}

/** The mark of one input, or the word "configured". */
export function TermOrigin({ origin }: { origin: ValueOrigin }) {
  const mark = originMark(origin);
  if (!mark) return <span className="text-[10px] text-gray-500" title="Configured: from the building configuration or set by an administrator">configured</span>;
  return <OriginIcon origin={mark} detail={origin === 'generated' ? 'a demo estimate, not from the building or a published rate' : undefined} />;
}

function Term({ term, lead }: { term: CostTerm; lead?: string }) {
  return (
    <span className="inline-flex items-baseline gap-1 whitespace-normal">
      {lead && <span className="text-gray-600">{lead}</span>}
      <span className="tabular-nums text-gray-200">{formatTerm(term)}</span>
      <span className="self-center"><TermOrigin origin={term.origin} /></span>
    </span>
  );
}

function Line({ line }: { line: CostLine }) {
  return (
    <li data-testid="cost-line" data-line-id={line.id} data-group={line.group} className="py-2">
      <div className="flex items-baseline justify-between gap-3">
        <span className="min-w-0 text-sm text-gray-100">{line.label}</span>
        <span data-testid="cost-line-amount" className="flex-shrink-0 text-right text-sm tabular-nums text-gray-100">
          {formatCompactRange(line.amount)}
          <span className="block text-[11px] text-gray-500">expected {formatCompactAmount(line.amount.expected)}</span>
        </span>
      </div>
      <div className="mt-1 flex flex-wrap items-baseline gap-x-2 gap-y-0.5 text-xs text-gray-400">
        <span className="text-gray-500">{line.quantity.label}:</span>
        <Term term={line.quantity} />
        <Term term={line.rate} lead="×" />
        {line.factors.map((f, i) => (
          <span key={i} className="inline-flex items-baseline gap-1">
            <Term term={f} lead="×" />
            <span className="text-gray-500">{f.label.charAt(0).toLowerCase() + f.label.slice(1)}</span>
          </span>
        ))}
      </div>
      {(line.uses.length > 0 || line.note) && (
        <p className="mt-1 text-[11px] leading-snug text-gray-500">
          {line.uses.length > 0 && (
            <>
              Uses: {line.uses.map((u, i) => (
                <span key={i}>
                  {i > 0 && '; '}
                  {u.label.charAt(0).toLowerCase() + u.label.slice(1)} {formatTerm(u)} <TermOrigin origin={u.origin} />
                </span>
              ))}
              .{' '}
            </>
          )}
          {line.note}
        </p>
      )}
    </li>
  );
}

const GROUP_ORDER: CostGroup[] = ['energy', 'business', 'labour', 'parts'];
const SIDE_LABEL = { 'if-ignored': 'If ignored — the chance of failure × what it would cost', 'act-now': 'Act now' } as const;

function Lines({ lines }: { lines: CostLine[] }) {
  const sides = lines.some((l) => l.side) ? (['if-ignored', 'act-now'] as const) : ([undefined] as const);
  return (
    <>
      {sides.map((side) => (
        <div key={side ?? 'all'} data-side={side}>
          {side && <h4 className="mt-3 text-xs font-semibold text-gray-200">{SIDE_LABEL[side]}</h4>}
          {GROUP_ORDER.map((group) => {
            const mine = lines.filter((l) => l.side === side && l.group === group);
            if (mine.length === 0) return null;
            return (
              <div key={group} className="mt-2">
                <h5 className="text-[11px] font-semibold uppercase tracking-wider text-gray-500">{COST_GROUP_LABEL[group]}</h5>
                <ul className="divide-y divide-gray-800/70">{mine.map((l) => <Line key={l.id} line={l} />)}</ul>
              </div>
            );
          })}
        </div>
      ))}
    </>
  );
}

function AssumptionsUsed({ rates, canEdit }: { rates: Rate[]; canEdit: boolean }) {
  if (rates.length === 0) return null;
  return (
    <div data-testid="cost-assumptions" className="mt-3 border-t border-gray-800 pt-3">
      <h4 className="flex flex-wrap items-baseline justify-between gap-2 text-[11px] font-semibold uppercase tracking-wider text-gray-500">
        Assumptions used
        {canEdit ? (
          <Link href="/admin/costs" data-testid="cost-assumptions-link" className="font-normal normal-case tracking-normal text-blue-400 hover:text-blue-300">
            Edit in Admin → Costs &amp; tariffs
          </Link>
        ) : (
          <span className="font-normal normal-case tracking-normal text-gray-500">Set by your administrator</span>
        )}
      </h4>
      <ul className="mt-1.5 grid grid-cols-1 gap-x-4 gap-y-1 text-xs sm:grid-cols-2">
        {rates.map((r) => (
          <li key={r.key} className="flex items-baseline justify-between gap-2" data-rate-key={r.key}>
            <span className="min-w-0 text-gray-400">
              {canEdit ? <Link href={`/admin/costs#${r.key}`} className="hover:text-gray-200">{r.label}</Link> : r.label}
            </span>
            <span className="flex flex-shrink-0 items-baseline gap-1 tabular-nums text-gray-200">
              {formatTerm({ label: r.label, low: r.low, expected: r.value, high: r.high, unit: r.unit, origin: r.origin })}
              <span className="self-center"><TermOrigin origin={r.origin} /></span>
            </span>
          </li>
        ))}
      </ul>
    </div>
  );
}

export interface CostEstimateProps {
  estimate: Estimate;
  /** Replaces the estimate's own headline. */
  label?: string;
  /** Whether the viewer may edit tariffs and assumptions (links the breakdown to the admin page). */
  canEdit?: boolean;
  /** Start with the breakdown open. */
  defaultOpen?: boolean;
  /** `compact`: one line and the info button. `block`: a headline figure with its rates below. */
  variant?: 'compact' | 'block';
  testId?: string;
  className?: string;
  /** Shown under the figure in the block variant. */
  children?: ReactNode;
}

/**
 * A dollar estimate. Always a range with its expected value, its origin
 * marks, and a button that opens the breakdown: every line as quantity × rate
 * with the origin of each input, what is left out, and the assumptions used.
 * There is no way to make this show a bare single number.
 */
export default function CostEstimate({ estimate, label, canEdit = false, defaultOpen = false, variant = 'compact', testId = 'cost-estimate', className = '', children }: CostEstimateProps) {
  const [open, setOpen] = useState(defaultOpen);
  const panelId = useId();
  const headline = label ?? estimate.headline;
  const plain = estimate.kind === 'prediction' ? plainSavingRange(estimate.money) : null;
  const button = (
    <button
      type="button"
      data-testid="cost-breakdown-toggle"
      aria-expanded={open}
      aria-controls={panelId}
      onClick={() => setOpen((v) => !v)}
      title="How this is estimated"
      className="inline-flex min-h-[28px] flex-shrink-0 items-center gap-1 rounded-md border border-gray-700 px-2 text-[11px] font-medium text-gray-300 hover:border-gray-500 hover:text-white focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-400"
    >
      <svg viewBox="0 0 16 16" className="h-3.5 w-3.5" fill="none" stroke="currentColor" strokeWidth={1.5} aria-hidden="true">
        <circle cx="8" cy="8" r="6.5" />
        <path d="M8 7.2v4M8 4.6v.6" strokeLinecap="round" />
      </svg>
      {open ? 'Hide breakdown' : 'How is this estimated?'}
    </button>
  );

  return (
    <div data-testid={testId} data-kind={estimate.kind} data-mark={estimate.mark} data-expected={Math.round(estimate.money.expected)} className={className}>
      {variant === 'block' ? (
        <>
          <div className="flex flex-wrap items-start justify-between gap-x-4 gap-y-2">
            <div className="min-w-0">
              <p className="flex items-center gap-1.5 text-xs text-gray-400">
                {headline} <EstimateMarks origins={estimate.origins} />
              </p>
              <p data-testid="cost-range" className="mt-0.5 text-lg font-semibold tabular-nums leading-tight text-gray-100">
                {formatCompactRange(estimate.money)}
                <span className="ml-2 text-sm font-normal text-gray-400">expected {formatCompactAmount(estimate.money.expected)}</span>
              </p>
            </div>
            {button}
          </div>
          {children}
        </>
      ) : (
        <p className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-gray-300">
          <span className="text-gray-400">{headline}:</span>
          <span data-testid="cost-range" className="font-semibold tabular-nums text-gray-100">{formatCompactMoney(estimate.money)}</span>
          <EstimateMarks origins={estimate.origins} />
          {button}
        </p>
      )}
      {/* A saving that may turn out negative is honest but hard to read: the same numbers, in words. */}
      {plain && (
        <p data-testid="cost-plain" className="mt-1 text-xs leading-relaxed text-gray-400">
          {plain}
        </p>
      )}

      {open && (
        <div id={panelId} data-testid="cost-breakdown" className="mt-3 rounded-md border border-gray-800 bg-[#0a0a14] p-3">
          <p className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-gray-400">
            <EstimateMarks origins={estimate.origins} />
            <span data-testid="cost-mark-label">{estimate.markLabel}.</span>
            <span>Each line is quantity × rate; every figure is a range (low – high) with its expected value.</span>
          </p>
          {estimate.ifIgnored && estimate.actNow && (
            <p data-testid="cost-sides" className="mt-2 text-xs leading-relaxed text-gray-300">
              If ignored: <span className="tabular-nums text-gray-100">{formatCompactMoney(estimate.ifIgnored)}</span>
              {estimate.probability && (
                <> — at a {formatPercent(estimate.probability.expected)} chance of failure ({formatPercent(estimate.probability.low)}–{formatPercent(estimate.probability.high)}, an assumption)</>
              )}
              . Act now: <span className="tabular-nums text-gray-100">{formatCompactMoney(estimate.actNow)}</span>.
            </p>
          )}
          {estimate.baselineCost && estimate.scenarioCost && (
            <p data-testid="cost-runs" className="mt-2 text-xs leading-relaxed text-gray-300">
              Energy over the horizon — baseline <span className="tabular-nums text-gray-100">{formatCompactMoney(estimate.baselineCost)}</span>, scenario{' '}
              <span className="tabular-nums text-gray-100">{formatCompactMoney(estimate.scenarioCost)}</span>.
            </p>
          )}
          {estimate.lines.length > 0 ? <Lines lines={estimate.lines} /> : <p className="mt-2 text-xs text-gray-400">Nothing to count.</p>}
          {estimate.lines.length > 0 && (
            <p data-testid="cost-total" className="mt-2 flex items-baseline justify-between gap-3 border-t border-gray-800 pt-2 text-sm font-semibold text-gray-100">
              <span>{headline}</span>
              <span className="tabular-nums">{formatCompactMoney(estimate.money)}</span>
            </p>
          )}
          {estimate.notes.length > 0 && (
            <ul data-testid="cost-notes" className="mt-3 list-disc space-y-0.5 pl-4 text-[11px] leading-snug text-gray-500">
              {estimate.notes.map((n) => <li key={n}>{n}</li>)}
            </ul>
          )}
          <AssumptionsUsed rates={estimate.assumptionsUsed} canEdit={canEdit} />
        </div>
      )}
    </div>
  );
}

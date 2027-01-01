'use client';

import Link from 'next/link';
import FaultFocusLink from '@/components/scene/fault/FaultFocusLink';
import { OriginIcon } from '@/components/DataOrigin';
import PredictionCost from '@/components/costing/PredictionCost';
import { formatAgo, placeParts, sensorHref } from '@/components/monitoring/format';
import type { PredictionsState } from '@/lib/predict/client';
import { predictionParts } from '@/lib/predict/text';
import type { Prediction } from '@/lib/predict/types';

/**
 * Early warnings are advisory, not alerts: they get their own neutral sky
 * treatment and a trend glyph — never the red / amber of an alarm.
 */
export function TrendGlyph({ kind, className = 'h-4 w-4' }: { kind: Prediction['kind']; className?: string }) {
  const path =
    kind === 'drifting-up'
      ? 'M2 12l4-4 3 3 5-6M10.5 5H14v3.5'
      : kind === 'drifting-down'
        ? 'M2 4l4 4 3-3 5 6M10.5 11H14V7.5'
        : 'M2 11h12M2 5h3M7 5h3M12 5h2';
  return (
    <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth={1.6} strokeLinecap="round" strokeLinejoin="round" className={`flex-shrink-0 ${className}`} aria-hidden="true">
      <path d={path} />
    </svg>
  );
}

const CONFIDENCE_LABEL: Record<Prediction['confidence'], string> = {
  high: 'High confidence',
  medium: 'Medium confidence',
  low: 'Low confidence',
};

/** The origin mark of a warning: what its readings are, and where its expected value comes from. */
export function PredictionOrigin({ prediction, className = '' }: { prediction: Pick<Prediction, 'origin' | 'expectedDetail'>; className?: string }) {
  return (
    <OriginIcon
      origin={prediction.origin}
      className={className}
      detail={
        prediction.origin === 'real'
          ? `readings fed by the building; ${prediction.expectedDetail}`
          : `this early warning is computed from generated readings; ${prediction.expectedDetail}`
      }
    />
  );
}

export function placeOf(p: Pick<Prediction, 'structureName' | 'floorName'>): string {
  return placeParts(p.structureName, p.floorName).join(' · ');
}

function Confidence({ prediction }: { prediction: Prediction }) {
  return (
    <span
      title={prediction.reason}
      className="flex-shrink-0 whitespace-nowrap rounded border border-sky-400/30 px-1.5 py-0.5 text-[10px] font-medium text-sky-200"
    >
      {CONFIDENCE_LABEL[prediction.confidence]}
    </span>
  );
}

interface Props {
  state: PredictionsState;
  /** `full`: the dashboard block. `compact`: the alerts page and other narrow columns. */
  variant?: 'full' | 'compact';
  /** Clock for "began … ago" (the evaluation time of the alerts shown beside it). */
  now: number;
  className?: string;
}

/**
 * The building's early warnings in plain words, soonest first. With none, one
 * quiet line. Each item links to the point in the 3D view.
 */
export default function EarlyWarnings({ state, variant = 'full', now, className = '' }: Props) {
  const list = state.data?.predictions ?? [];
  const compact = variant === 'compact';
  const heading = (
    <h2 className="flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wider text-gray-500">
      Early warnings
      {list.length > 0 && <span className="rounded-full bg-sky-500/20 px-1.5 text-[11px] font-semibold tabular-nums normal-case text-sky-200">{list.length}</span>}
      <span className="font-normal normal-case tracking-normal text-gray-600">· advisory, not alerts</span>
    </h2>
  );

  if (list.length === 0) {
    return (
      <section data-testid="early-warnings" data-count="0" aria-label="Early warnings" className={className}>
        {heading}
        <p data-testid="early-warnings-empty" className="mt-1 text-xs text-gray-500">
          {state.data
            ? 'No early warnings — every point is tracking its expected value.'
            : state.error
              ? 'Early warnings are unavailable right now.'
              : 'Checking every point against its expected value…'}
        </p>
      </section>
    );
  }

  return (
    <section data-testid="early-warnings" data-count={list.length} aria-label="Early warnings" className={className}>
      {heading}
      <ul className={`mt-2 ${compact ? 'space-y-1.5' : 'space-y-2'}`}>
        {list.map((p) => {
          const parts = predictionParts(p);
          const began = formatAgo(p.startedAt, now);
          return (
            <li key={p.sensorId} className="relative">
              <FaultFocusLink subject={{ kind: 'warning', id: p.sensorId }} variant="corner" testId="early-warning-3d" />
              <Link
                href={sensorHref(p.sensorId)}
                data-testid="early-warning"
                data-sensor-id={p.sensorId}
                data-kind={p.kind}
                data-confidence={p.confidence}
                title="Show this point in the 3D view"
                className={`group flex items-start gap-2.5 rounded-lg border border-sky-500/30 bg-sky-500/[0.06] transition-colors hover:border-sky-400/60 hover:bg-sky-500/10 focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-400 ${
                  compact ? 'px-2.5 py-2' : 'px-3 py-2.5'
                }`}
              >
                <span className="mt-0.5 text-sky-300">
                  <TrendGlyph kind={p.kind} />
                </span>
                <span className="min-w-0 flex-1">
                  <span className="block text-sm leading-snug text-gray-100">
                    <PredictionOrigin prediction={p} className="mr-1.5" />
                    <span className="font-semibold text-white">{p.sensorName}</span> {parts.what}
                  </span>
                  <span className="mt-0.5 block text-xs leading-snug text-gray-300">
                    {parts.values} — <span className="font-medium text-sky-100">{parts.outlook}</span>
                  </span>
                  <span className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-1 text-[11px] leading-snug text-gray-500">
                    <span>{placeOf(p)}</span>
                    {began && <span>began {began}</span>}
                    {compact && <Confidence prediction={p} />}
                  </span>
                </span>
                {!compact && (
                  <span className="flex flex-shrink-0 flex-col items-end gap-1.5">
                    <Confidence prediction={p} />
                    <span className="text-[11px] text-blue-400 group-hover:text-blue-300">View point →</span>
                  </span>
                )}
              </Link>
              <PredictionCost prediction={p} buildingId={state.data?.buildingId} now={now} />
            </li>
          );
        })}
      </ul>
    </section>
  );
}

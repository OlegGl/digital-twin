'use client';

/**
 * The small on-screen key of fault focus, with the two controls that belong to
 * it: step along the chain, and "show everything". It replaces the systems
 * legend while a problem is in focus.
 */
import type { FaultFocus, FocusRole } from '@/lib/faultFocus';
import { ROLE_MEANING } from '@/lib/faultFocus';
import { LINK_STYLE, ROLE_STYLE } from './focusStyle';

interface Props {
  focus: FaultFocus;
  /** Colour of the cause (the severity's). */
  causeColour: string;
  showAll: boolean;
  onToggleShowAll: () => void;
  /** 1-based position of the current step, 0 before the first step. */
  stepIndex: number;
  onStep: (delta: number) => void;
  /** Labels shown in the scene right now, of `focus.relevantCount`. */
  labelsShown: number | null;
  compact?: boolean;
}

const KEY_TEXT: Record<FocusRole, string> = {
  cause: 'Cause',
  subject: 'Traced',
  affected: 'Affected',
  downstream: 'Depends on it',
  upstream: 'Feeds it',
  evidence: 'Evidence',
};

function LineSample({ dashed, hex }: { dashed: boolean; hex: string }) {
  return (
    <svg width="22" height="8" viewBox="0 0 22 8" aria-hidden="true" className="flex-shrink-0">
      <line x1="1" y1="4" x2="15" y2="4" stroke={hex} strokeWidth="2" strokeDasharray={dashed ? '4 3' : undefined} />
      <path d="M14 0.8 21 4 14 7.2z" fill={hex} />
    </svg>
  );
}

export default function FocusBar({ focus, causeColour, showAll, onToggleShowAll, stepIndex, onStep, labelsShown, compact = false }: Props) {
  const roles = (['cause', 'subject', 'affected', 'upstream', 'downstream', 'evidence'] as const).filter((r) => focus.counts[r] > 0);
  const total = focus.steps.length;
  const btn =
    'flex h-9 min-w-[36px] items-center justify-center rounded border border-gray-700 px-2 text-xs text-gray-200 hover:bg-white/5 focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-400 disabled:opacity-40';
  const hidden = labelsShown === null ? 0 : Math.max(0, focus.relevantCount - labelsShown);

  return (
    <div
      data-testid="focus-bar"
      data-hud="focus-bar"
      className={`absolute left-4 z-20 max-w-[calc(100vw-2rem)] rounded-lg border border-gray-800 bg-[#111118]/92 px-2.5 py-2 backdrop-blur-sm ${compact ? 'top-14' : 'bottom-4'}`}
    >
      {!compact && (
        <ul data-testid="focus-key" aria-label="Key to the marks" className="mb-2 grid grid-cols-2 gap-x-4 gap-y-1 text-[11px] text-gray-300">
          {roles.map((r) => (
            <li key={r} className="flex items-center gap-1.5" title={ROLE_MEANING[r]}>
              <span aria-hidden="true" className="w-3 text-center" style={{ color: r === 'cause' || r === 'affected' ? causeColour : ROLE_STYLE[r].hex }}>
                {ROLE_STYLE[r].glyph}
              </span>
              <span className="whitespace-nowrap">{KEY_TEXT[r]}</span>
              {(r === 'upstream' || r === 'downstream') && focus.links.some((l) => l.role === r) && (
                <LineSample dashed={LINK_STYLE[r].dashed} hex={LINK_STYLE[r].hex} />
              )}
              <span className="ml-auto tabular-nums text-gray-500">{focus.counts[r]}</span>
            </li>
          ))}
          {focus.ties.length > 0 && (
            <li className="col-span-2 flex items-center gap-1.5 text-gray-400" title="A point tied to equipment by name and floor — not a connection in the drawing">
              <svg width="22" height="8" viewBox="0 0 22 8" aria-hidden="true" className="flex-shrink-0">
                <line x1="1" y1="4" x2="21" y2="4" stroke={LINK_STYLE.tie.hex} strokeWidth="1.3" strokeDasharray="2 3" />
              </svg>
              <span>Inferred tie (not drawn)</span>
            </li>
          )}
        </ul>
      )}
      <div className="flex items-center gap-1.5">
        <button type="button" data-testid="focus-prev" onClick={() => onStep(-1)} disabled={total < 2} aria-label="Previous relevant item" title="Previous (,)" className={btn}>
          <span aria-hidden="true">‹</span>
        </button>
        <span data-testid="focus-step" className="min-w-[3.25rem] text-center text-[11px] tabular-nums text-gray-300" aria-live="polite">
          {stepIndex > 0 ? `${stepIndex} of ${total}` : `${total} item${total === 1 ? '' : 's'}`}
        </span>
        <button type="button" data-testid="focus-next" onClick={() => onStep(1)} disabled={total < 2} aria-label="Next relevant item" title="Next (.)" className={btn}>
          <span aria-hidden="true">›</span>
        </button>
        <button
          type="button"
          data-testid="focus-show-all"
          aria-pressed={showAll}
          onClick={onToggleShowAll}
          title={showAll ? 'Hide everything that is not relevant' : 'Also show the systems that are not relevant, faintly'}
          className={`${btn} ml-1 whitespace-nowrap ${showAll ? 'border-blue-500/60 bg-blue-600/20 text-blue-200' : ''}`}
        >
          {showAll ? 'Only relevant' : 'Show everything'}
        </button>
      </div>
      {!compact && hidden > 0 && (
        <p data-testid="focus-label-count" className="mt-1.5 text-[10px] text-gray-500">
          {labelsShown} labelled · {hidden} more in the list
        </p>
      )}
    </div>
  );
}

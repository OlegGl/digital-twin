'use client';

/**
 * Where the view is while a problem is in focus: "⌂ Site › Fault focus: <title> ×".
 * It takes the breadcrumb's place and carries the state other screens and
 * tests read (`data-testid="fault-focus"`).
 */
import type { FocusSubject } from '@/lib/faultFocus';

interface Props {
  subject: FocusSubject;
  state: 'loading' | 'ready' | 'missing';
  title: string;
  /** The relevant set in one sentence (title attribute and screen readers). */
  sentence: string;
  relevantCount: number;
  /** How many focus levels are open (a trace opened from a fault is 2). */
  depth: number;
  siteName: string;
  message: string | null;
  /** What the subject turned out to be, when that differs (an early warning that has become an alarm, or is gone). */
  shownAs?: FocusSubject['kind'];
  /** One level back (Esc). */
  onBack: () => void;
  /** Leave fault focus altogether. */
  onClose: () => void;
}

const PREFIX: Record<FocusSubject['kind'], string> = {
  alert: 'Fault focus',
  incident: 'Fault focus',
  warning: 'Early warning',
  node: 'Tracing',
  point: 'Tracing',
};

export default function FocusChip({ subject, state, title, sentence, relevantCount, depth, siteName, message, shownAs, onBack, onClose }: Props) {
  return (
    <>
      <nav
        aria-label="Fault focus"
        data-testid="fault-focus"
        data-hud="breadcrumb"
        data-subject={subject.kind}
        data-subject-id={subject.id}
        data-trace={subject.kind === 'node' ? subject.trace : undefined}
        data-state={state}
        data-relevant-count={relevantCount}
        data-depth={depth}
        className="absolute left-4 top-4 z-20 flex h-8 max-w-[calc(100vw-5.5rem)] min-w-0 items-center rounded-lg border border-gray-800 bg-[#111118]/90 px-1 text-xs backdrop-blur-sm sm:max-w-[min(34rem,calc(100vw-27rem))]"
      >
        <button
          type="button"
          data-testid="focus-chip-site"
          onClick={onClose}
          title={`Leave fault focus — back to ${siteName}`}
          className="hidden flex-shrink-0 truncate rounded px-1.5 py-1 text-blue-300 hover:bg-white/5 hover:text-blue-200 focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-400 sm:block sm:max-w-[9rem]"
        >
          <span className="mr-1 text-blue-400" aria-hidden="true">⌂</span>
          {siteName}
        </button>
        <span className="hidden px-0.5 text-gray-600 sm:inline" aria-hidden="true">›</span>
        {depth > 1 && (
          <button
            type="button"
            data-testid="focus-chip-back"
            onClick={onBack}
            title="Back to the fault this was opened from (Esc)"
            aria-label="Back one level"
            className="flex-shrink-0 rounded px-1.5 py-1 text-blue-300 hover:bg-white/5 focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-400"
          >
            <span aria-hidden="true">‹</span> Back
          </button>
        )}
        <span className="flex min-w-0 items-center px-1.5 py-1" aria-current="location" title={sentence || title}>
          <span className="flex-shrink-0 text-gray-400">{PREFIX[shownAs ?? subject.kind]}:&nbsp;</span>
          <span data-testid="focus-chip-title" className="truncate font-medium text-white">{title}</span>
        </span>
        <button
          type="button"
          data-testid="focus-exit"
          onClick={onClose}
          aria-label="Leave fault focus"
          title="Leave fault focus (Esc)"
          className="ml-0.5 flex h-6 w-6 flex-shrink-0 items-center justify-center rounded text-gray-400 hover:bg-white/10 hover:text-white focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-400"
        >
          <svg className="h-3.5 w-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24" aria-hidden="true">
            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" />
          </svg>
        </button>
      </nav>
      {state === 'missing' && (
        <div
          role="alert"
          data-testid="fault-focus-missing"
          data-hud="focus-panel"
          className="absolute left-1/2 top-24 z-20 w-[min(22rem,calc(100vw-2rem))] -translate-x-1/2 rounded-lg border border-orange-500/50 bg-[#111118]/95 p-4 text-center shadow-2xl"
        >
          <div className="text-sm font-semibold text-white">Nothing to focus on</div>
          <p className="mt-1 text-xs leading-relaxed text-gray-300">{message ?? 'This item could not be found.'}</p>
          <button
            type="button"
            onClick={onClose}
            className="mt-3 inline-flex min-h-[36px] items-center rounded-md border border-gray-600 px-4 text-xs text-gray-100 hover:bg-white/5 focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-400"
          >
            Back to the building
          </button>
        </div>
      )}
    </>
  );
}

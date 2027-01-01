/**
 * Small pieces the simulation screens share: what each kind of item is called
 * and looks like, a chip for one item, the level of a finding in words, and
 * "3 h ago". No state, no data fetching.
 */
import type { FindingSeverity } from '@/lib/whatif/types';
import type { ItemChip, ItemType } from '@/lib/simulations/types';

/** The kinds of item in the order they are listed everywhere. */
export const ITEM_TYPES: ItemType[] = ['weather', 'equipment', 'utility', 'sensor', 'control'];

export const ITEM_TYPE_LABEL: Record<ItemType, string> = {
  weather: 'Weather',
  equipment: 'Equipment out of service',
  utility: 'Utility lost',
  sensor: 'Sensor reading',
  control: 'Control',
};

/** One word per kind, for a chip. */
export const ITEM_TYPE_SHORT: Record<ItemType, string> = {
  weather: 'Weather',
  equipment: 'Equipment',
  utility: 'Utility',
  sensor: 'Sensor',
  control: 'Control',
};

/** A different outline for each kind of item, so the kind never rests on colour. */
export function ItemTypeIcon({ type, className = 'h-3.5 w-3.5' }: { type: ItemType; className?: string }) {
  const common = { viewBox: '0 0 16 16', fill: 'none', stroke: 'currentColor', strokeWidth: 1.5, strokeLinecap: 'round', strokeLinejoin: 'round', className: `flex-shrink-0 ${className}`, 'aria-hidden': true } as const;
  switch (type) {
    case 'weather': // a cloud
      return <svg {...common}><path d="M4.5 12.5h7a3 3 0 0 0 .4-5.97A4 4 0 0 0 4.2 7.6 2.5 2.5 0 0 0 4.5 12.5z" /></svg>;
    case 'equipment': // a machine with a bar through it
      return <svg {...common}><rect x="2.5" y="4" width="11" height="8" rx="1.2" /><path d="M5 8h6" /><path d="M5 14h6" /></svg>;
    case 'utility': // a supply line, cut
      return <svg {...common}><path d="M1.5 8h4M10.5 8h4" /><path d="M7 5.5l-1.5 5M10.5 5.5L9 10.5" /></svg>;
    case 'sensor': // a gauge
      return <svg {...common}><path d="M2.5 11.5a5.5 5.5 0 1 1 11 0" /><path d="M8 11.5l2.6-3.6" /><path d="M2.5 11.5h11" /></svg>;
    case 'control': // a slider
      return <svg {...common}><path d="M2 5h12M2 11h12" /><circle cx="6" cy="5" r="1.7" fill="currentColor" /><circle cx="10.5" cy="11" r="1.7" fill="currentColor" /></svg>;
  }
}

/** One thing a simulation includes: its kind (icon and word for screen readers), its label, when it applies. */
export function ItemChipView({ chip, testId = 'sim-chip' }: { chip: ItemChip; testId?: string }) {
  return (
    <span
      data-testid={testId}
      data-type={chip.type}
      data-item-id={chip.itemId}
      title={`${ITEM_TYPE_LABEL[chip.type]}: ${chip.label}${chip.when ? ` — ${chip.when}` : ''}`}
      className="inline-flex max-w-full items-center gap-1.5 rounded-full border border-gray-700 bg-white/[0.03] px-2.5 py-1 text-xs text-gray-200"
    >
      <span className="text-gray-400"><ItemTypeIcon type={chip.type} /></span>
      <span className="sr-only">{ITEM_TYPE_SHORT[chip.type]}:</span>
      <span className="min-w-0 truncate">{chip.label}</span>
      {chip.when && <span className="flex-shrink-0 text-gray-500">· {chip.when}</span>}
    </span>
  );
}

/** Chips grouped by kind, in the fixed order of `ITEM_TYPES`. */
export function groupChips(chips: ItemChip[]): Array<{ type: ItemType; chips: ItemChip[] }> {
  return ITEM_TYPES.map((type) => ({ type, chips: chips.filter((c) => c.type === type) })).filter((g) => g.chips.length > 0);
}

// ─── the level of a finding ──────────────────────────────────────────────────

export const SEVERITY_WORD: Record<FindingSeverity, string> = { problem: 'Problem', watch: 'Watch', info: 'Info' };
/** Orange for a problem (pure red is the alarm state of the live building), amber for watch. */
export const SEVERITY_TEXT: Record<FindingSeverity, string> = { problem: 'text-orange-300', watch: 'text-amber-300', info: 'text-gray-400' };

/** A different shape for each level, so the level never rests on colour alone. */
export function SeverityIcon({ severity, className = 'h-4 w-4' }: { severity: FindingSeverity; className?: string }) {
  const common = { viewBox: '0 0 16 16', fill: 'none', stroke: 'currentColor', strokeWidth: 1.6, strokeLinecap: 'round', strokeLinejoin: 'round', className: `flex-shrink-0 ${className}`, 'aria-hidden': true } as const;
  if (severity === 'problem') return <svg {...common}><path d="M5.2 1.5h5.6l3.7 3.7v5.6l-3.7 3.7H5.2l-3.7-3.7V5.2z" /><path d="M5.8 5.8l4.4 4.4M10.2 5.8l-4.4 4.4" /></svg>;
  if (severity === 'watch') return <svg {...common}><path d="M8 2l6.5 11.5h-13z" /><path d="M8 6.5v3.2M8 11.6v.1" /></svg>;
  return <svg {...common}><circle cx="8" cy="8" r="6.5" /><path d="M8 7.2v4M8 4.6v.1" /></svg>;
}

/** The level in words with its shape: "Problem", "Watch", "Info". */
export function SeverityWord({ severity }: { severity: FindingSeverity }) {
  return (
    <span className={`inline-flex items-center gap-1 text-[11px] font-semibold uppercase tracking-wide ${SEVERITY_TEXT[severity]}`}>
      <SeverityIcon severity={severity} />
      {SEVERITY_WORD[severity]}
    </span>
  );
}

// ─── time ────────────────────────────────────────────────────────────────────

/** "just now", "12 min ago", "3 h ago", "5 days ago" — and the date beyond a month. */
export function timeAgo(iso: string, nowMs: number): string {
  const then = Date.parse(iso);
  if (!Number.isFinite(then)) return '';
  const minutes = Math.floor((nowMs - then) / 60_000);
  if (minutes < 1) return 'just now';
  if (minutes < 60) return `${minutes} min ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours} h ago`;
  const days = Math.floor(hours / 24);
  if (days <= 30) return `${days} day${days === 1 ? '' : 's'} ago`;
  return new Date(then).toLocaleDateString('en-US', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'America/Los_Angeles' });
}

/** The shared look of buttons and fields on the simulation screens. */
export const BTN = 'inline-flex min-h-[40px] items-center justify-center gap-1.5 rounded-md border px-3 text-sm font-medium transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-400 disabled:cursor-not-allowed disabled:opacity-50';
export const BTN_PRIMARY = `${BTN} border-blue-500 bg-blue-600 text-white hover:bg-blue-500`;
export const BTN_PLAIN = `${BTN} border-gray-700 text-gray-200 hover:bg-white/5`;
export const BTN_DANGER = `${BTN} border-orange-500/60 text-orange-200 hover:bg-orange-500/10`;
export const FIELD = 'rounded-md border border-gray-700 bg-[#0a0a0f] px-2 text-sm text-gray-100 placeholder:text-gray-600 focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-400 aria-[invalid=true]:border-orange-400';

/** Session-storage key under which the editor leaves "Saved …" for the list to show once: `{ id, text }`. */
export const FLASH_KEY = 'simulations-flash';

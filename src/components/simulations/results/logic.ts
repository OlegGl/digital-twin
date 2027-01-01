/**
 * The pure part of the run-and-results screen: how a time axis is ticked and
 * labelled for a run of any length, which columns the data table can show and
 * how it is paged and filtered, and how chips, findings and runs are grouped
 * and worded. No React, no fetch: unit-tested in `tests/simulation-results.test.ts`.
 *
 * All times are Seattle wall-clock time — the building's, and the time the
 * findings of a run are written in.
 */
import { seattleOffsetMinutes } from '@/lib/model/climate';
import type { FindingSeverity } from '@/lib/whatif/types';
import type {
  AppliedItem, ItemChip, ItemType, RunHeader, RunResolution, SeriesRow, SeriesSide, SimulationFinding, SimulationIssue,
} from '@/lib/simulations/types';
import { seattleMidnight } from '@/lib/simulations/window';

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

// ─── Seattle time in words ───────────────────────────────────────────────────

export interface LocalParts {
  year: number;
  /** 0 = January. */
  month: number;
  day: number;
  hour: number;
  minute: number;
  /** 0 = Sunday. */
  weekday: number;
}

/** What Seattle's wall clock and calendar show at an instant. */
export function seattleParts(ms: number): LocalParts {
  const local = new Date(ms - seattleOffsetMinutes(ms) * MINUTE);
  return {
    year: local.getUTCFullYear(), month: local.getUTCMonth(), day: local.getUTCDate(),
    hour: local.getUTCHours(), minute: local.getUTCMinutes(), weekday: local.getUTCDay(),
  };
}

const pad = (n: number) => String(n).padStart(2, '0');
const dateString = (year: number, month: number, day: number) => {
  // Date.UTC normalises a day past the end of the month.
  const d = new Date(Date.UTC(year, month, day));
  return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`;
};

/** "3 am", "3:15 pm", "12 am". */
export function clockWords(hour: number, minute: number): string {
  const h = hour % 12 === 0 ? 12 : hour % 12;
  return `${h}${minute ? `:${pad(minute)}` : ''} ${hour < 12 ? 'am' : 'pm'}`;
}

/** "Fri 2 Jan 2026". */
export function dayWords(ms: number): string {
  const p = seattleParts(ms);
  return `${WEEKDAYS[p.weekday]} ${p.day} ${MONTHS[p.month]} ${p.year}`;
}

/** "Fri 2 Jan 2026, 3:15 am" — always with the date and the year, so it reads the same in a run of any length. */
export function momentWords(ms: number): string {
  const p = seattleParts(ms);
  return `${dayWords(ms)}, ${clockWords(p.hour, p.minute)}`;
}

/** What one stored row covers, for a tooltip or a table row: a quarter hour, an hour or a calendar day. */
export function rowTimeWords(t: number, resolution: RunResolution): string {
  if (resolution === 'day') return dayWords(t);
  return momentWords(t);
}

/** The same, saying what the row is when it is more than one model step. */
export function rowSpanWords(t: number, resolution: RunResolution): string {
  if (resolution === 'day') return `${dayWords(t)} — the whole day`;
  if (resolution === 'hour') return `${momentWords(t)} — the hour from then`;
  return momentWords(t);
}

export const RESOLUTION_WORDS: Record<RunResolution, { row: string; per: string; each: string; mean: string; peak: string }> = {
  '15min': { row: '15 minutes', per: '15 minutes', each: 'Each row is one 15-minute step of the model.', mean: '', peak: '' },
  hour: { row: '1 hour', per: 'hour', each: 'Each row is one hour: four 15-minute steps of the model.', mean: 'hourly mean', peak: 'highest in the hour' },
  day: { row: '1 day', per: 'day', each: 'Each row is one Seattle calendar day: up to 96 15-minute steps of the model.', mean: 'daily mean', peak: 'highest in the day' },
};

// ─── the time axis of a chart ────────────────────────────────────────────────

export type TickUnit = 'minute' | 'hour' | 'day' | 'half-month' | 'month';

export interface TimeAxis {
  /** Where the ticks are (epoch ms), all inside the run. */
  ticks: number[];
  /** What the ticks step in: decides how they are labelled. */
  unit: TickUnit;
  /** Minutes, hours, days or months between two ticks (1 for 'half-month'). */
  step: number;
  /** True when a tick shows a date rather than only a time of day. */
  dated: boolean;
  format: (t: number) => string;
}

function everyNthMinute(from: number, to: number, stepMinutes: number, limit: number): number[] | null {
  const out: number[] = [];
  const grid = 15 * MINUTE;
  for (let t = Math.ceil(from / grid) * grid; t <= to; t += grid) {
    const p = seattleParts(t);
    if ((p.hour * 60 + p.minute) % stepMinutes !== 0) continue;
    out.push(t);
    if (out.length > limit) return null;
  }
  return out;
}

/** Every Seattle midnight from `from` to `to`, both included when they are one. */
function midnights(from: number, to: number): number[] {
  const out: number[] = [];
  const p = seattleParts(from);
  for (let i = 0; i < 400; i++) {
    const t = seattleMidnight(dateString(p.year, p.month, p.day + i));
    if (t > to) break;
    if (t >= from) out.push(t);
  }
  return out;
}

/**
 * Ticks for a run from `from` to `to`: the finest of quarter hours, hours,
 * days, half months and months that needs at most `maxTicks` of them, each on
 * a round Seattle time (a full hour, a midnight, the 1st or the 15th).
 *
 * Labels: a time of day for ticks within a day, with the date in its place at
 * midnight ("Sat 2 Jan"); "2 Jan" for days; "Jan", with the year on the first
 * tick and on every January, for months. A run that is longer than a day and a
 * half therefore always has dates on its axis.
 */
export function timeAxis(from: number, to: number, maxTicks = 6): TimeAxis {
  const candidates: Array<{ unit: TickUnit; step: number; ticks: () => number[] | null }> = [];
  const days = (to - from) / (24 * HOUR);
  if (days <= 14) {
    for (const minutes of [15, 30, 60, 120, 180, 360, 720]) {
      candidates.push({
        unit: minutes < 60 ? 'minute' : 'hour', step: minutes < 60 ? minutes : minutes / 60,
        ticks: () => everyNthMinute(from, to, minutes, maxTicks),
      });
    }
  }
  let nights: number[] | null = null;
  const allNights = () => (nights ??= midnights(from, to));
  for (const step of [1, 2, 7]) {
    candidates.push({ unit: 'day', step, ticks: () => allNights().filter((_, i) => i % step === 0) });
  }
  candidates.push({ unit: 'half-month', step: 1, ticks: () => allNights().filter((t) => [1, 15].includes(seattleParts(t).day)) });
  for (const step of [1, 2, 3, 6]) {
    candidates.push({
      unit: 'month', step,
      ticks: () => allNights().filter((t) => seattleParts(t).day === 1).filter((_, i) => i % step === 0),
    });
  }

  let chosen: { unit: TickUnit; step: number; ticks: number[] } | null = null;
  let fallback: { unit: TickUnit; step: number; ticks: number[] } | null = null;
  for (const c of candidates) {
    const ticks = c.ticks();
    if (!ticks || ticks.length > maxTicks) continue;
    if (ticks.length >= 2) {
      chosen = { unit: c.unit, step: c.step, ticks };
      break;
    }
    if (ticks.length === 1 && !fallback) fallback = { unit: c.unit, step: c.step, ticks };
  }
  const axis = chosen ?? fallback ?? { unit: 'hour' as TickUnit, step: 1, ticks: [from] };
  const first = axis.ticks[0];
  const format = (t: number): string => {
    const p = seattleParts(t);
    if (axis.unit === 'minute' || axis.unit === 'hour') {
      return p.hour === 0 && p.minute === 0 ? `${WEEKDAYS[p.weekday]} ${p.day} ${MONTHS[p.month]}` : clockWords(p.hour, p.minute);
    }
    if (axis.unit === 'month') return t === first || p.month === 0 ? `${MONTHS[p.month]} ${p.year}` : MONTHS[p.month];
    return `${p.day} ${MONTHS[p.month]}`;
  };
  const dated = axis.unit === 'day' || axis.unit === 'half-month' || axis.unit === 'month'
    || axis.ticks.some((t) => { const p = seattleParts(t); return p.hour === 0 && p.minute === 0; });
  return { ...axis, dated, format };
}

// ─── when items apply: the shaded spans of a chart ───────────────────────────

export interface Span {
  from: number;
  to: number;
}

/**
 * The stretches of a run in which something the model follows applies for only
 * part of the window, merged where they touch or overlap (so shading never
 * stacks). Items that apply to the whole window shade nothing: the whole chart
 * is theirs. Items the model does not follow (a forced sensor reading, a loss
 * of water) do not move a line, so they are left out.
 */
export function shadedSpans(items: Array<Pick<AppliedItem, 'from' | 'to' | 'model'>>, window: { from: number; to: number }): Span[] {
  const spans = items
    .filter((i) => i.model !== 'not-modelled' && i.model !== 'no-effect')
    .map((i) => ({ from: Math.max(i.from, window.from), to: Math.min(i.to, window.to) }))
    .filter((s) => s.to > s.from && (s.from > window.from || s.to < window.to))
    .sort((a, b) => a.from - b.from);
  const out: Span[] = [];
  for (const s of spans) {
    const last = out[out.length - 1];
    if (last && s.from <= last.to) last.to = Math.max(last.to, s.to);
    else out.push({ ...s });
  }
  return out;
}

// ─── the data table ──────────────────────────────────────────────────────────

export interface Measure {
  id: string;
  /** Column heading. */
  label: string;
  unit: string;
  group: 'Weather' | 'Loop' | 'Heating and cooling' | 'Plant' | 'Electricity' | 'Gas' | 'Electric demand by structure';
  /** Decimals shown. */
  digits: number;
  /** What the figure is within a row of more than one step: "mean", "lowest", "highest", "total", "fewest", "most". */
  kind: 'mean' | 'lowest' | 'highest' | 'total' | 'fewest' | 'most';
  read: (side: SeriesSide) => number;
  /** Shown when nothing else has been chosen. */
  initial?: boolean;
  /** Only worth a column when a row is more than one step (it equals the mean otherwise). */
  aggregatedOnly?: boolean;
}

/** Every column the table can show for a run, in the order of the chooser. */
export function measuresFor(resolution: RunResolution, structures: Array<{ id: string; name: string }>): Measure[] {
  const all: Measure[] = [
    { id: 'outdoor', label: 'Outdoor', unit: '°F', group: 'Weather', digits: 1, kind: 'mean', read: (s) => s.outdoorF.mean, initial: true },
    { id: 'outdoor-min', label: 'Outdoor, lowest', unit: '°F', group: 'Weather', digits: 1, kind: 'lowest', read: (s) => s.outdoorF.min, aggregatedOnly: true },
    { id: 'outdoor-max', label: 'Outdoor, highest', unit: '°F', group: 'Weather', digits: 1, kind: 'highest', read: (s) => s.outdoorF.max, aggregatedOnly: true },
    { id: 'loop', label: 'Loop supply', unit: '°F', group: 'Loop', digits: 1, kind: 'mean', read: (s) => s.loopSupplyF.mean, initial: true },
    { id: 'loop-min', label: 'Loop supply, lowest', unit: '°F', group: 'Loop', digits: 1, kind: 'lowest', read: (s) => s.loopSupplyF.min, aggregatedOnly: true },
    { id: 'loop-max', label: 'Loop supply, highest', unit: '°F', group: 'Loop', digits: 1, kind: 'highest', read: (s) => s.loopSupplyF.max, aggregatedOnly: true },
    { id: 'loop-return', label: 'Loop return', unit: '°F', group: 'Loop', digits: 1, kind: 'mean', read: (s) => s.loopReturnF },
    { id: 'heating', label: 'Heating load', unit: 'kBtu/h', group: 'Heating and cooling', digits: 0, kind: 'mean', read: (s) => s.heatingKbtuH.mean },
    { id: 'cooling', label: 'Cooling load', unit: 'kBtu/h', group: 'Heating and cooling', digits: 0, kind: 'mean', read: (s) => s.coolingKbtuH.mean },
    { id: 'unmet-heating', label: 'Heating unmet', unit: 'kBtu/h', group: 'Heating and cooling', digits: 0, kind: 'highest', read: (s) => s.unmetHeatingKbtuH.peak, initial: true },
    { id: 'unmet-cooling', label: 'Cooling unmet', unit: 'kBtu/h', group: 'Heating and cooling', digits: 0, kind: 'highest', read: (s) => s.unmetCoolingKbtuH.peak },
    { id: 'unmet-heating-total', label: 'Heating unmet, total', unit: 'kBtu', group: 'Heating and cooling', digits: 0, kind: 'total', read: (s) => s.unmetHeatingKbtu },
    { id: 'unmet-cooling-total', label: 'Cooling unmet, total', unit: 'kBtu', group: 'Heating and cooling', digits: 0, kind: 'total', read: (s) => s.unmetCoolingKbtu },
    { id: 'boilers-firing', label: 'Boilers firing', unit: '', group: 'Plant', digits: 0, kind: 'most', read: (s) => s.boilersFiringPeak, initial: true },
    { id: 'boilers-available', label: 'Boilers in service', unit: '', group: 'Plant', digits: 0, kind: 'fewest', read: (s) => s.boilersAvailableMin },
    { id: 'boilers-needed', label: 'Boilers called for', unit: '', group: 'Plant', digits: 0, kind: 'most', read: (s) => s.boilersNeededPeak },
    { id: 'rejected', label: 'Heat rejected', unit: 'kBtu/h', group: 'Plant', digits: 0, kind: 'mean', read: (s) => s.heatRejectedKbtuH.mean },
    { id: 'rejection-capacity', label: 'Heat rejection in service', unit: 'kBtu/h', group: 'Plant', digits: 0, kind: 'fewest', read: (s) => s.heatRejectionCapacityMinKbtuH },
    { id: 'rejection-needed', label: 'Heat rejection called for', unit: 'kBtu/h', group: 'Plant', digits: 0, kind: 'most', read: (s) => s.heatRejectionNeededPeakKbtuH },
    { id: 'kw', label: 'Electric demand', unit: 'kW', group: 'Electricity', digits: 0, kind: 'mean', read: (s) => s.electricKw.mean, initial: true },
    { id: 'kw-peak', label: 'Electric demand, peak', unit: 'kW', group: 'Electricity', digits: 0, kind: 'highest', read: (s) => s.electricKw.peak, aggregatedOnly: true },
    { id: 'kwh', label: 'Electricity', unit: 'kWh', group: 'Electricity', digits: 0, kind: 'total', read: (s) => s.electricityKwh },
    { id: 'gas', label: 'Gas', unit: 'therms', group: 'Gas', digits: 1, kind: 'total', read: (s) => s.gasTherms, initial: true },
    { id: 'gas-rate', label: 'Gas rate', unit: 'therms/h', group: 'Gas', digits: 1, kind: 'mean', read: (s) => s.gasThermsH.mean },
    ...structures.map((st): Measure => ({
      id: `kw-${st.id}`, label: st.name.split(' — ')[0], unit: 'kW', group: 'Electric demand by structure', digits: 0, kind: 'mean',
      read: (s) => s.structureKw[st.id] ?? 0,
    })),
  ];
  return resolution === '15min' ? all.filter((m) => !m.aggregatedOnly) : all;
}

export const initialMeasureIds = (measures: Measure[]): string[] => measures.filter((m) => m.initial).map((m) => m.id);

/** Baseline and scenario differ in this measure of the row. */
export const cellDiffers = (row: SeriesRow, measure: Measure): boolean => measure.read(row.baseline) !== measure.read(row.scenario);

/** Baseline and scenario differ in this row — in ANY measure the run stores, shown or not. */
export function rowDiffers(row: SeriesRow, measures: Measure[]): boolean {
  for (const m of measures) if (cellDiffers(row, m)) return true;
  return false;
}

export interface TableRow {
  /** Position in the run, from 0 — stays the same when the table is filtered. */
  index: number;
  row: SeriesRow;
  differs: boolean;
}

/** The rows of a run for the table, each marked with whether its two sides differ; optionally only those that do. */
export function tableRows(rows: SeriesRow[], measures: Measure[], onlyDiffering: boolean): { rows: TableRow[]; differing: number } {
  const marked = rows.map((row, index) => ({ index, row, differs: rowDiffers(row, measures) }));
  const differing = marked.reduce((n, r) => n + (r.differs ? 1 : 0), 0);
  return { rows: onlyDiffering ? marked.filter((r) => r.differs) : marked, differing };
}

export interface Page<T> {
  /** The page shown, from 1 — the one asked for, brought back inside what there is. */
  page: number;
  pages: number;
  /** First and last item on the page, counted from 1 (0 and 0 when there is none). */
  first: number;
  last: number;
  total: number;
  items: T[];
}

export function pageOf<T>(items: T[], page: number, size: number): Page<T> {
  const pages = Math.max(1, Math.ceil(items.length / size));
  const shown = Math.min(pages, Math.max(1, Math.floor(page) || 1));
  const start = (shown - 1) * size;
  const slice = items.slice(start, start + size);
  return { page: shown, pages, first: slice.length ? start + 1 : 0, last: start + slice.length, total: items.length, items: slice };
}

/** The page on which the item at `index` (from 0) sits. */
export const pageWith = (index: number, size: number): number => Math.floor(Math.max(0, index) / size) + 1;

/** A figure of the table: fixed decimals, thousands separated, a true minus sign. */
export function figure(value: number, digits: number): string {
  if (!Number.isFinite(value)) return '—';
  const text = Math.abs(value).toLocaleString('en-US', { minimumFractionDigits: digits, maximumFractionDigits: digits });
  return value < 0 && Number(text.replace(/,/g, '')) !== 0 ? `−${text}` : text;
}

// ─── chips, findings, runs ───────────────────────────────────────────────────

export const ITEM_GROUPS: Array<{ type: ItemType; label: string }> = [
  { type: 'weather', label: 'Weather' },
  { type: 'equipment', label: 'Equipment' },
  { type: 'utility', label: 'Utilities' },
  { type: 'sensor', label: 'Sensors' },
  { type: 'control', label: 'Controls' },
];

export type ChipLike = Pick<ItemChip, 'itemId' | 'type' | 'label' | 'when'>;

/** What a simulation includes, grouped by kind in a fixed order; kinds with nothing are left out. */
export function groupChips<T extends ChipLike>(chips: T[]): Array<{ type: ItemType; label: string; chips: T[] }> {
  return ITEM_GROUPS
    .map((g) => ({ ...g, chips: chips.filter((c) => c.type === g.type) }))
    .filter((g) => g.chips.length > 0);
}

export const SEVERITY_LABEL: Record<FindingSeverity, string> = { problem: 'Problem', watch: 'Watch', info: 'Info' };
const SEVERITY_RANK: Record<FindingSeverity, number> = { problem: 0, watch: 1, info: 2 };

/** Worst first; findings of one level keep the order the run gave them. */
export function worstFirst<T extends Pick<SimulationFinding, 'severity'>>(findings: T[]): T[] {
  return findings
    .map((f, i) => ({ f, i }))
    .sort((a, b) => SEVERITY_RANK[a.f.severity] - SEVERITY_RANK[b.f.severity] || a.i - b.i)
    .map(({ f }) => f);
}

/** "2 problems, 1 to watch, 4 notes" — only the levels that occur. */
export function countsInWords(counts: Record<FindingSeverity, number>): string {
  const parts = [
    counts.problem ? `${counts.problem} problem${counts.problem === 1 ? '' : 's'}` : '',
    counts.watch ? `${counts.watch} to watch` : '',
    counts.info ? `${counts.info} note${counts.info === 1 ? '' : 's'}` : '',
  ].filter(Boolean);
  return parts.join(', ') || 'no findings';
}

/** Run headers, newest first, each once (a run just made may also be in the list that was loaded). */
export function mergeRuns(...lists: RunHeader[][]): RunHeader[] {
  const seen = new Map<string, RunHeader>();
  for (const list of lists) for (const h of list) if (!seen.has(h.id)) seen.set(h.id, h);
  return [...seen.values()].sort((a, b) => (a.startedAt < b.startedAt ? 1 : a.startedAt > b.startedAt ? -1 : 0));
}

// ─── errors ──────────────────────────────────────────────────────────────────

export interface Failure {
  /**
   * 'not-found': no such simulation or run; 'no-model': the building has no behaviour model;
   * 'invalid': the building can no longer take the configuration (see `issues`); 'error': anything else.
   */
  kind: 'not-found' | 'no-model' | 'invalid' | 'error';
  message: string;
  issues: SimulationIssue[];
}

/** What went wrong with a call, from the error the client threw. The sentence is the API's own. */
export function failureOf(err: unknown): Failure {
  const e = err as { message?: unknown; status?: unknown; issues?: unknown } | null;
  const message = typeof e?.message === 'string' && e.message ? e.message : 'The request failed';
  const status = typeof e?.status === 'number' ? e.status : 0;
  const issues = Array.isArray(e?.issues) ? (e.issues as SimulationIssue[]) : [];
  if (status === 404) return { kind: /behaviour model/i.test(message) ? 'no-model' : 'not-found', message, issues };
  if (status === 400) return { kind: 'invalid', message, issues };
  return { kind: 'error', message, issues };
}

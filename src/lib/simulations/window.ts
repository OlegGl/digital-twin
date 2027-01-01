/**
 * The window of a simulation on the model's time axis: where it starts and
 * ends, when each item applies inside it, and how all of that reads in words.
 * Pure; Seattle wall-clock time throughout (the building's).
 */
import { seattleOffsetMinutes, seattleTime } from '@/lib/model/climate';
import { STEP_MINUTES } from '@/lib/model/inputs';
import { tonightWindow } from '@/lib/whatif/changes';
import { seattleClock } from '@/lib/whatif/findings';
import { MAX_WINDOW_DAYS, type ItemWindow, type RunResolution, type SimulationWindow } from './types';

export const HOUR = 3_600_000;
export const DAY = 24 * HOUR;
const STEP = STEP_MINUTES * 60_000;
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/** The instant at which Seattle's wall clock shows the given local time (`localMs`: that clock read as if it were UTC). */
function fromSeattleLocal(localMs: number): number {
  for (const offset of [480, 420]) {
    const ms = localMs + offset * 60_000;
    if (seattleOffsetMinutes(ms) === offset) return ms;
  }
  // The hour skipped when the clocks go forward: take it as standard time.
  return localMs + 480 * 60_000;
}

/** Midnight Seattle time at the start of a 'YYYY-MM-DD' date. */
export function seattleMidnight(date: string): number {
  const [y, m, d] = date.split('-').map(Number);
  return fromSeattleLocal(Date.UTC(y, m - 1, d));
}

/** The same Seattle wall-clock time `months` calendar months later (the 31st becomes the month's last day where there is none). */
export function addSeattleMonths(ms: number, months: number): number {
  const local = new Date(ms - seattleOffsetMinutes(ms) * 60_000);
  const target = new Date(Date.UTC(local.getUTCFullYear(), local.getUTCMonth() + months, 1));
  const lastDay = new Date(Date.UTC(target.getUTCFullYear(), target.getUTCMonth() + 1, 0)).getUTCDate();
  return fromSeattleLocal(Date.UTC(
    target.getUTCFullYear(), target.getUTCMonth(), Math.min(local.getUTCDate(), lastDay),
    local.getUTCHours(), local.getUTCMinutes(),
  ));
}

export interface ResolvedWindow {
  /** First and last instant simulated, both on the 15-minute grid. */
  from: number;
  to: number;
  hours: number;
  /** The instant "tonight" is counted from: the time of the run for a window that starts now, else its start. */
  anchor: number;
}

/** A window that is longer than a simulation may be, or shorter than an hour. */
export class WindowError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'WindowError';
  }
}

/**
 * The window on the time axis. 'now' is `nowMs` snapped down to the model's
 * 15-minute grid; a date is midnight Seattle time. A day is 24 hours; months
 * are calendar months in Seattle time (1 January + 3 months ends 1 April).
 *
 * @throws WindowError when it comes to more than 366 days.
 */
export function resolveWindow(window: SimulationWindow, nowMs: number): ResolvedWindow {
  const from = window.start.kind === 'now' ? Math.floor(nowMs / STEP) * STEP : seattleMidnight(window.start.date);
  const { value, unit } = window.length;
  const to = unit === 'hours' ? from + value * HOUR : unit === 'days' ? from + value * DAY : addSeattleMonths(from, value);
  const hours = Math.round((to - from) / HOUR);
  if (hours < 1 || hours > MAX_WINDOW_DAYS * 24) {
    throw new WindowError(`A simulation covers from 1 hour to ${MAX_WINDOW_DAYS} days; this window is ${lengthInWords(hours)}`);
  }
  return { from, to: from + hours * HOUR, hours, anchor: window.start.kind === 'now' ? nowMs : from };
}

/** What one stored row of a run is, by the length of its window: short runs keep every model step. */
export function resolutionFor(hours: number): RunResolution {
  if (hours <= 14 * 24) return '15min';
  if (hours <= 92 * 24) return 'hour';
  return 'day';
}

export const RESOLUTION_NOTE: Record<RunResolution, string> = {
  '15min': 'Every 15-minute step of the model is kept.',
  hour: 'The model steps every 15 minutes; the rows kept are hours (mean, lowest and highest, peaks and totals of the four steps in each).',
  day: 'The model steps every 15 minutes; the rows kept are Seattle calendar days (mean, lowest and highest, peaks and totals of the steps in each).',
};

export interface ItemSpan {
  /** First instant the item applies, and the first it no longer does (epoch ms). */
  from: number;
  to: number;
  /** True when it runs to the end of the window: the window's last step is then included. */
  toEnd: boolean;
}

/** When an item applies inside a window. Null: it starts after the window has ended. */
export function itemSpan(when: ItemWindow | undefined, window: ResolvedWindow): ItemSpan | null {
  if (!when) return { from: window.from, to: window.to, toEnd: true };
  const range = when.kind === 'tonight' ? tonightWindow(window.anchor) : when;
  const from = window.from + range.startHours * HOUR;
  if (from >= window.to) return null;
  const to = Math.min(window.to, from + range.durationHours * HOUR);
  return { from, to, toEnd: to === window.to };
}

/** Whether a step at `t` is inside the span (the window's last step belongs to a span that runs to the end). */
export const inSpan = (span: ItemSpan, t: number): boolean => t >= span.from && (t < span.to || span.toEnd);

// ─── words ───────────────────────────────────────────────────────────────────

const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`;
const trim1 = (v: number) => String(Math.round(v * 10) / 10);

/** "36 hours", "14 days", "90 days" — in days from three days on (a day more or less an hour where the clocks change). */
export function lengthInWords(hours: number): string {
  const days = Math.round(hours / 24);
  if (hours >= 72 && Math.abs(hours - days * 24) <= 1) return plural(days, 'day');
  return plural(Math.round(hours * 10) / 10, 'hour');
}

/** "1 Jan 2026" for a 'YYYY-MM-DD' date. */
export function dateInWords(date: string): string {
  const [y, m, d] = date.split('-').map(Number);
  return `${d} ${MONTHS[m - 1]} ${y}`;
}

/** "From now, 48 hours" · "1 Jan 2026, 3 months". */
export function windowLabel(window: SimulationWindow): string {
  const length = plural(window.length.value, window.length.unit.slice(0, -1));
  return window.start.kind === 'now' ? `From now, ${length}` : `${dateInWords(window.start.date)}, ${length}`;
}

/** When an item applies, as configured; null for the whole window. */
export function whenLabel(when: ItemWindow | undefined): string | null {
  if (!when) return null;
  if (when.kind === 'tonight') return 'The first night, 8 pm to 8 am';
  const duration = when.durationHours >= 72 && when.durationHours % 24 === 0 ? plural(when.durationHours / 24, 'day') : `${trim1(when.durationHours)} h`;
  if (when.startHours === 0) return `The first ${duration}`;
  const start = when.startHours >= 72 && when.startHours % 24 === 0 ? plural(when.startHours / 24, 'day') : `${trim1(when.startHours)} h`;
  return `Starts after ${start}, lasts ${duration}`;
}

/** "Thu 15 Jan, 3 am" in Seattle time, to the nearest quarter hour — for runs too long for a weekday to say which day. */
export function seattleDateClock(ms: number): string {
  const clock = seattleClock(ms);
  // `seattleClock` rounds to the quarter hour; take the date from the same rounded instant.
  const rounded = Math.round(ms / STEP) * STEP;
  const local = new Date(rounded - seattleOffsetMinutes(rounded) * 60_000);
  const space = clock.indexOf(' ');
  return `${clock.slice(0, space)} ${local.getUTCDate()} ${MONTHS[local.getUTCMonth()]},${clock.slice(space)}`;
}

/** The clock a run's sentences use: weekday and time for a run of up to six days, with the date beyond that. */
export function clockFor(hours: number): (ms: number) => string {
  return hours <= 6 * 24 ? seattleClock : seattleDateClock;
}

/** The Seattle calendar day an instant falls in, as a running number (for daily rows). */
export function seattleDayIndex(ms: number): number {
  return Math.floor((ms - seattleOffsetMinutes(ms) * 60_000) / DAY);
}

export { seattleTime };

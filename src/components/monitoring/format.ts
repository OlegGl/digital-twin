import type { Alert, Severity } from '@/lib/monitoring/types';

/** "1 h 20 min", "12 min", "2 d 3 h", "under a minute". */
export function formatDuration(ms: number): string {
  const mins = Math.floor(Math.max(0, ms) / 60_000);
  if (mins < 1) return 'under a minute';
  if (mins < 60) return `${mins} min`;
  const hours = Math.floor(mins / 60);
  if (hours < 24) {
    const m = mins % 60;
    return m ? `${hours} h ${m} min` : `${hours} h`;
  }
  const days = Math.floor(hours / 24);
  const h = hours % 24;
  return h ? `${days} d ${h} h` : `${days} d`;
}

/** "1 h 20 min ago" / "just now". `now` of 0 means the clock is not ready yet. */
export function formatAgo(iso: string, now: number): string {
  const t = Date.parse(iso);
  if (!now || Number.isNaN(t)) return '';
  const diff = now - t;
  if (diff < 60_000) return 'just now';
  return `${formatDuration(diff)} ago`;
}

// One time format app-wide: 12-hour local clock; the date is added whenever
// the day is not obvious from context.
const TIME_OPTS: Intl.DateTimeFormatOptions = { hour: 'numeric', minute: '2-digit', hour12: true };
const DAY_OPTS: Intl.DateTimeFormatOptions = { month: 'short', day: 'numeric' };

export function formatClock(iso: string | number): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  return d.toLocaleTimeString('en-US', TIME_OPTS);
}

/** Time of day, with the date added when it is not today. */
export function formatDateTime(iso: string | number): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  const sameDay = d.toDateString() === new Date().toDateString();
  const time = d.toLocaleTimeString('en-US', TIME_OPTS);
  return sameDay ? time : `${d.toLocaleDateString('en-US', DAY_OPTS)}, ${time}`;
}

/** Always date + time (chart tooltips, titles). */
export function formatFullTime(iso: string | number): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  return `${d.toLocaleDateString('en-US', DAY_OPTS)}, ${d.toLocaleTimeString('en-US', TIME_OPTS)}`;
}

/** Axis tick text for a chart spanning `spanMs`: clock up to 24 h, dates beyond. */
export function formatAxisTime(t: string | number, spanMs: number): string {
  const d = new Date(t);
  if (Number.isNaN(d.getTime())) return '';
  if (spanMs > 3 * 86_400_000) return d.toLocaleDateString('en-US', DAY_OPTS);
  if (spanMs > 86_400_000 + 60_000) {
    return `${d.toLocaleDateString('en-US', DAY_OPTS)} ${d.toLocaleTimeString('en-US', { hour: 'numeric', hour12: true })}`;
  }
  return d.toLocaleTimeString('en-US', TIME_OPTS);
}

/** Round, evenly spaced time ticks inside [from, to]. */
export function timeTicks(from: number, to: number, target = 6): number[] {
  const span = to - from;
  const H = 3_600_000;
  const steps = [0.25 * H, 0.5 * H, H, 2 * H, 3 * H, 4 * H, 6 * H, 12 * H, 24 * H, 48 * H, 120 * H, 168 * H];
  const step = steps.find((s) => span / s <= target) ?? steps[steps.length - 1];
  const ticks: number[] = [];
  if (step >= 24 * H) {
    const d = new Date(from);
    d.setHours(0, 0, 0, 0);
    for (let t = d.getTime(); t <= to; t += step) if (t >= from) ticks.push(t);
    return ticks;
  }
  // Align to local midnight so ticks land on round local hours.
  const midnight = new Date(from);
  midnight.setHours(0, 0, 0, 0);
  const first = midnight.getTime() + Math.ceil((from - midnight.getTime()) / step) * step;
  for (let t = first; t <= to; t += step) ticks.push(t);
  return ticks;
}

/** Quantities that cannot be negative: their axes never go below 0. */
export function isNonNegativeUnit(unit: string): boolean {
  return !/°|deg/i.test(unit);
}

export const isStatusUnit = (unit: string) => unit === 'status';

/** A y axis that contains every value (readings and limits) and lands on round ticks. */
export function niceAxis(values: number[], unit: string): { domain: [number, number]; ticks: number[] } {
  if (isStatusUnit(unit)) return { domain: [0, 1.25], ticks: [0, 1] };
  const finite = values.filter((v) => Number.isFinite(v));
  if (finite.length === 0) return { domain: [0, 1], ticks: [0, 1] };
  const nonNeg = isNonNegativeUnit(unit);
  let lo = Math.min(...finite);
  let hi = Math.max(...finite);
  if (hi - lo < 1e-6) {
    lo -= 1;
    hi += 1;
  }
  const pad = (hi - lo) * 0.08;
  lo -= pad;
  hi += pad;
  if (nonNeg) lo = Math.max(0, lo);
  // A quantity that is near zero anyway reads best from a zero baseline.
  if (nonNeg && lo < (hi - lo) * 0.35) lo = 0;
  const rough = (hi - lo) / 5;
  const mag = 10 ** Math.floor(Math.log10(rough));
  const step = [1, 2, 2.5, 5, 10].map((m) => m * mag).find((v) => v >= rough) ?? 10 * mag;
  const start = Math.floor(lo / step + 1e-9) * step;
  const end = Math.ceil(hi / step - 1e-9) * step;
  const ticks: number[] = [];
  for (let v = start; v <= end + step / 2; v += step) ticks.push(Math.round(v * 1000) / 1000);
  return { domain: [ticks[0], ticks[ticks.length - 1]], ticks };
}

export function formatAxisValue(v: number, unit: string): string {
  if (isStatusUnit(unit)) return v >= 1 ? 'Alarm' : 'Normal';
  return Math.abs(v) >= 1000 ? `${Math.round(v / 100) / 10}k` : String(Math.round(v * 100) / 100);
}

export function formatValue(value: number | null | undefined, unit: string): string {
  if (value === null || value === undefined || Number.isNaN(value)) return 'No data';
  if (unit === 'status') return value >= 1 ? 'ALARM' : 'Normal';
  const abs = Math.abs(value);
  const text = abs >= 1000 ? Math.round(value).toLocaleString() : (Math.round(value * 10) / 10).toString();
  return `${text} ${unit}`;
}

/** Structure and floor, without saying the same thing twice ("Whole Foods Market · Whole Foods Market"). */
export function placeParts(structureName?: string, floorName?: string): string[] {
  const s = structureName?.trim();
  const f = floorName?.trim();
  if (s && f) {
    if (f.toLowerCase().includes(s.toLowerCase())) return [f];
    if (s.toLowerCase().includes(f.toLowerCase())) return [s];
  }
  return [s, f].filter((x): x is string => !!x);
}

export function alertLocation(a: Pick<Alert, 'structureName' | 'floorName' | 'sensorName'>): string {
  return [...placeParts(a.structureName, a.floorName), a.sensorName].filter(Boolean).join(' · ');
}

/** Is the fault still present? "Act now" as opposed to "sign off". */
export const isActive = (a: Pick<Alert, 'condition'>) => a.condition === 'active';

/** "in 3 h 8 min" / "now" — always derived from the breach time, so there is one number and one clock. */
export function formatUntil(iso: string, now: number): string {
  const t = Date.parse(iso);
  if (!now || Number.isNaN(t)) return `at ${formatDateTime(iso)}`;
  return t - now > 60_000 ? `in ${formatDuration(t - now)}` : 'now';
}

export const SEVERITY_META: Record<
  Severity,
  { label: string; text: string; bg: string; border: string; bar: string; hex: string }
> = {
  critical: {
    label: 'Critical',
    text: 'text-red-300',
    bg: 'bg-red-500/15',
    border: 'border-red-500/50',
    bar: 'bg-red-500',
    hex: '#ef4444',
  },
  warning: {
    label: 'Warning',
    text: 'text-amber-300',
    bg: 'bg-amber-500/15',
    border: 'border-amber-500/50',
    bar: 'bg-amber-400',
    hex: '#f59e0b',
  },
  info: {
    label: 'Info',
    text: 'text-sky-300',
    bg: 'bg-sky-500/15',
    border: 'border-sky-500/50',
    bar: 'bg-sky-400',
    hex: '#38bdf8',
  },
};

export const SEVERITY_RANK: Record<Severity, number> = { critical: 0, warning: 1, info: 2 };

/** Link to an alert's detail. */
export function alertHref(alertId: string): string {
  return `/alerts?alert=${encodeURIComponent(alertId)}`;
}

/** Link to the 3D view with a sensor selected. */
export function sensorHref(sensorId: string): string {
  return `/?sensor=${encodeURIComponent(sensorId)}`;
}

/** Colours for a sensor's computed live status. */
export const STATUS_HEX = { normal: '#4ade80', warning: '#f59e0b', alert: '#ef4444' } as const;
export type LiveStatus = keyof typeof STATUS_HEX;

export function statusLabel(status: LiveStatus): string {
  return status === 'alert' ? 'In alarm' : status === 'warning' ? 'Warning' : 'Normal';
}

export function statusClasses(status: LiveStatus): string {
  return status === 'alert'
    ? 'text-red-300 bg-red-500/15'
    : status === 'warning'
      ? 'text-amber-300 bg-amber-500/15'
      : 'text-green-400 bg-green-400/10';
}

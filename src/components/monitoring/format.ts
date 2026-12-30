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

export function formatClock(iso: string | number): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  return d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
}

/** Time of day, with the date added when it is not today. */
export function formatDateTime(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  const today = new Date();
  const sameDay = d.toDateString() === today.toDateString();
  const time = d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  return sameDay ? time : `${d.toLocaleDateString([], { month: 'short', day: 'numeric' })}, ${time}`;
}

export function formatValue(value: number | null | undefined, unit: string): string {
  if (value === null || value === undefined || Number.isNaN(value)) return 'No data';
  if (unit === 'status') return value >= 1 ? 'ALARM' : 'Normal';
  const abs = Math.abs(value);
  const text = abs >= 1000 ? Math.round(value).toLocaleString() : (Math.round(value * 10) / 10).toString();
  return `${text} ${unit}`;
}

export function alertLocation(a: Pick<Alert, 'structureName' | 'floorName' | 'sensorName'>): string {
  return [a.structureName, a.floorName, a.sensorName].filter(Boolean).join(' · ');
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

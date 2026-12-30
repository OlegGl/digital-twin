import { SensorType } from '@/types';
import { formatValue } from './format';

export interface LimitLine {
  value: number;
  label: string;
  direction: 'above' | 'below';
}

interface SensorLike {
  type: SensorType;
  unit: string;
  min: number;
  max: number;
  role?: string;
  alarm?: { low?: number; high?: number };
}

/**
 * The alarm limits a point is judged by: its configured `alarm` limits when it
 * has them, otherwise the limits the detection rules derive from its rating
 * (docs/MONITORING_SCENARIOS.md §3).
 */
export function sensorLimits(s: SensorLike): LimitLine[] {
  const lines: LimitLine[] = [];
  const add = (value: number | undefined, direction: 'above' | 'below', name: string) => {
    if (typeof value === 'number' && Number.isFinite(value)) {
      lines.push({ value, direction, label: `${name} ${formatValue(value, s.unit)}` });
    }
  };
  if (s.alarm && (s.alarm.high !== undefined || s.alarm.low !== undefined)) {
    add(s.alarm.high, 'above', 'High limit');
    add(s.alarm.low, 'below', 'Low limit');
    return lines;
  }
  switch (s.type) {
    case SensorType.HVAC:
      if (!s.role || s.role === 'zone-temp') {
        add(80, 'above', 'High limit');
        add(62, 'below', 'Low limit');
      }
      break;
    case SensorType.ELECTRICAL:
      add(Math.round(s.max * 0.8 * 10) / 10, 'above', 'Overload (80 %)');
      break;
    case SensorType.GAS:
      add(Math.round(s.max * 0.95 * 100) / 100, 'above', 'Leak limit (95 %)');
      break;
    case SensorType.WATER:
      add(Math.round(s.max * 0.9 * 10) / 10, 'above', 'Burst limit (90 %)');
      break;
    default:
      break;
  }
  return lines;
}

/** Short text for lists: "62 – 80 °F", "≤ 120 kW", "Alarm at 1". */
export function limitSummary(s: SensorLike): string {
  if (s.type === SensorType.FIRE) return 'Alarm on any trip';
  const lines = sensorLimits(s);
  const high = lines.find((l) => l.direction === 'above');
  const low = lines.find((l) => l.direction === 'below');
  if (high && low) return `Limits ${low.value} – ${formatValue(high.value, s.unit)}`;
  if (high) return `Limit ${formatValue(high.value, s.unit)}`;
  if (low) return `Low limit ${formatValue(low.value, s.unit)}`;
  return 'No fixed limit';
}

/**
 * How much room the reading has before its nearest limit, as a fraction of the
 * point's range (0 = at the limit, negative = beyond it). Infinity when the
 * point has no limit or no reading.
 */
export function headroom(s: SensorLike, value: number | null | undefined): number {
  if (value === null || value === undefined) return Infinity;
  const span = Math.max(1e-9, s.max - s.min);
  let best = Infinity;
  for (const l of sensorLimits(s)) {
    const room = l.direction === 'above' ? l.value - value : value - l.value;
    best = Math.min(best, room / span);
  }
  return best;
}

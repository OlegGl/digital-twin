/**
 * The words of an early warning. Pure, and shared by server and client so the
 * same warning reads the same everywhere.
 */
import type { Prediction } from './types';

const round = (v: number, digits: number) => {
  const f = 10 ** digits;
  return Math.round(v * f) / f;
};

/** A reading with its unit: one decimal, thousands grouped. */
export function formatReading(value: number, unit: string): string {
  const text = Math.abs(value) >= 1000 ? Math.round(value).toLocaleString('en-US') : String(round(value, 1));
  return `${text} ${unit}`;
}

/** A rate: two significant decimals for small rates ("0.35 °F/h"), fewer for large ones ("15 °F/h"). */
export function formatRate(perHour: number, unit: string): string {
  const abs = Math.abs(perHour);
  const text = abs >= 10 ? String(Math.round(abs)) : abs >= 1 ? String(round(abs, 1)) : String(round(abs, 2));
  return `${text} ${unit}/h`;
}

/** Hours as an operator would say them: "25 min", "1 h 30 min", "8 h", "2 d". */
export function formatHours(hours: number): string {
  if (hours < 1 / 12) return 'under 5 min';
  if (hours < 1.5) {
    const mins = Math.max(5, Math.round((hours * 60) / 5) * 5);
    return mins < 60 ? `${mins} min` : mins === 60 ? '1 h' : `1 h ${mins - 60} min`;
  }
  if (hours < 10) {
    const halves = Math.round(hours * 2) / 2;
    return `${halves} h`;
  }
  if (hours < 48) return `${Math.round(hours)} h`;
  return `${round(hours / 24, 1)} d`;
}

/** "6–11 h", "20–35 min", "8 h or more". */
export function formatHoursRange(range: [number, number | null]): string {
  const [lo, hi] = range;
  if (hi === null) return `${formatHours(lo)} or more`;
  const a = formatHours(lo);
  const b = formatHours(hi);
  if (a === b) return a;
  const unitOf = (s: string) => (/^[\d.]+ (min|h|d)$/.exec(s)?.[1] ?? null);
  return unitOf(a) && unitOf(a) === unitOf(b) ? `${a.split(' ')[0]}–${b}` : `${a} – ${b}`;
}

function duration(ms: number): string {
  return formatHours(Math.max(0, ms) / 3_600_000);
}

/** "in about 8 h (6–11 h)" */
export function etaText(p: Pick<Prediction, 'etaHours' | 'etaRangeHours'>): string {
  if (p.etaHours === undefined) return '';
  const about = p.etaHours < 1 / 12 ? 'in under 5 min' : `in about ${formatHours(p.etaHours)}`;
  if (!p.etaRangeHours) return about;
  const range = formatHoursRange(p.etaRangeHours);
  return range === formatHours(p.etaHours) ? about : `${about} (${range})`;
}

/** The parts of the sentence, so a UI can set them apart. */
export function predictionParts(p: Omit<Prediction, 'reason' | 'summary'>): { what: string; values: string; outlook: string } {
  const side = p.residual >= 0 ? 'above' : 'below';
  const what =
    p.kind === 'off-expected'
      ? `is reading ${formatReading(Math.abs(p.residual), p.unit)} ${side} expected`
      : `is drifting ${p.kind === 'drifting-up' ? 'up' : 'down'} ${formatRate(p.slopePerHour, p.unit)}`;
  const values = `expected ${formatReading(p.expected, p.unit)}, reading ${formatReading(p.actual, p.unit)}`;
  let outlook: string;
  if (p.limit && p.etaHours !== undefined) {
    outlook = `reaches its ${formatReading(p.limit.value, p.unit)} limit ${etaText(p)}`;
  } else if (p.kind === 'off-expected') {
    outlook = p.limit
      ? `holding steady, ${formatReading(Math.abs(p.limit.value - p.actual), p.unit)} from its ${formatReading(p.limit.value, p.unit)} limit`
      : 'holding steady';
  } else {
    outlook = p.limit ? `its ${formatReading(p.limit.value, p.unit)} limit is more than 2 days away at this rate` : 'no alarm limit on that side';
  }
  return { what, values, outlook };
}

/** Confidence reason and the one-sentence summary. */
export function describe(
  p: Omit<Prediction, 'reason' | 'summary'>,
  /** How long the reading has been outside its normal band (ms). */
  outsideMs: number,
  now: number,
): { reason: string; summary: string } {
  const parts = predictionParts(p);
  const summary = `${p.sensorName} ${parts.what} — ${parts.values} — ${parts.outlook}`;
  const outside = `Outside its normal range for ${duration(outsideMs)}`;
  const since = duration(now - Date.parse(p.startedAt));
  let reason: string;
  if (p.kind === 'off-expected') {
    reason = `${outside} without moving further — a sustained offset, not a trend`;
  } else if (p.confidence === 'high') {
    reason = `${outside} and moving steadily the same way since it began ${since} ago`;
  } else if (p.confidence === 'medium') {
    reason = `${outside} and moving steadily the same way; the estimate firms up as the trend continues`;
  } else {
    reason = `${outside} only — a fast change seen in a few readings, so the timing is rough`;
  }
  return { reason, summary };
}

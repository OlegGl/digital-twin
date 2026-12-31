/**
 * Generated inputs: a Seattle climate profile, sun strength and schedules of
 * use. Everything here is GENERATED — deterministic functions of the time, with
 * no randomness and no network. It fills in wherever real weather is missing
 * and it drives the typical year the model is checked against.
 */
import type { UseKind } from './types';

const HOUR = 3_600_000;
const DAY = 24 * HOUR;

// ─── Seattle wall-clock time (US daylight-saving rules), without Intl ────────

function nthSundayUtc(year: number, month: number, n: number, utcHour: number): number {
  const first = new Date(Date.UTC(year, month, 1)).getUTCDay();
  const day = 1 + ((7 - first) % 7) + 7 * (n - 1);
  return Date.UTC(year, month, day, utcHour);
}

/** Minutes Seattle is behind UTC at this instant (480 in winter, 420 in summer). */
export function seattleOffsetMinutes(ms: number): number {
  const year = new Date(ms).getUTCFullYear();
  const start = nthSundayUtc(year, 2, 2, 10); // second Sunday of March, 2 am PST
  const end = nthSundayUtc(year, 10, 1, 9);   // first Sunday of November, 2 am PDT
  return ms >= start && ms < end ? 420 : 480;
}

export interface LocalTime {
  /** Hour of the day with fraction, 0…24. */
  hour: number;
  /** 0 = Sunday. */
  weekday: number;
  /** 0 = January. */
  month: number;
  /** Position within the month, 0…1. */
  monthFraction: number;
  /** Day of the year, 0-based, with fraction. */
  dayOfYear: number;
}

export function seattleTime(ms: number): LocalTime {
  const local = new Date(ms - seattleOffsetMinutes(ms) * 60_000);
  const year = local.getUTCFullYear();
  const month = local.getUTCMonth();
  const hour = local.getUTCHours() + local.getUTCMinutes() / 60 + local.getUTCSeconds() / 3600;
  const daysInMonth = new Date(Date.UTC(year, month + 1, 0)).getUTCDate();
  const dayOfYear = (Date.UTC(year, month, local.getUTCDate()) - Date.UTC(year, 0, 1)) / DAY + hour / 24;
  return {
    hour,
    weekday: local.getUTCDay(),
    month,
    monthFraction: (local.getUTCDate() - 1 + hour / 24) / daysInMonth,
    dayOfYear,
  };
}

// ─── outdoor temperature ─────────────────────────────────────────────────────

/** Approximate 1991–2020 normals for Seattle: monthly mean temperature and daily range, °F. */
export const SEATTLE_MONTHLY_MEAN_F = [42.0, 43.4, 46.5, 50.5, 56.5, 61.3, 66.5, 66.9, 61.9, 53.2, 46.0, 41.4];
export const SEATTLE_DAILY_RANGE_F = [10, 13, 15, 17, 19, 19, 22, 22, 19, 13, 10, 9];

/** A monthly table read at a point in the year, blending from mid-month to mid-month. */
function monthly(table: number[], time: LocalTime): number {
  const pos = time.month + time.monthFraction - 0.5;
  const i = Math.floor(pos);
  const f = pos - i;
  return table[(i + 12) % 12] * (1 - f) + table[(i + 13) % 12] * f;
}

/**
 * Generated outdoor temperature for Seattle, °F: the monthly normal, a daily
 * swing that peaks mid-afternoon, and slow waves standing in for passing
 * weather systems (a few °F over days). Deterministic.
 */
export function generatedOutdoorF(ms: number): number {
  const time = seattleTime(ms);
  const mean = monthly(SEATTLE_MONTHLY_MEAN_F, time);
  const range = monthly(SEATTLE_DAILY_RANGE_F, time);
  const daily = (range / 2) * Math.cos((2 * Math.PI * (time.hour - 15)) / 24);
  const days = ms / DAY;
  const systems =
    3.5 * Math.sin((2 * Math.PI * days) / 6.3) +
    2.0 * Math.sin((2 * Math.PI * days) / 2.9 + 1) +
    2.5 * Math.sin((2 * Math.PI * days) / 17 + 2);
  return mean + daily + systems;
}

// ─── sun ─────────────────────────────────────────────────────────────────────

const LATITUDE_RAD = (47.62 * Math.PI) / 180;
/** Share of clear-sky sun that typically gets through the cloud, by month. */
const CLEARNESS = [0.35, 0.42, 0.5, 0.55, 0.6, 0.62, 0.75, 0.72, 0.65, 0.48, 0.36, 0.32];

/** Generated sun strength, 0…1: height of the sun over Seattle times the usual cloudiness of the month. */
export function generatedSolar(ms: number): number {
  const time = seattleTime(ms);
  // Solar time follows standard time: noon falls near 12:10 PST.
  const standardHour = (((ms - 480 * 60_000) % DAY) + DAY) % DAY / HOUR;
  const declination = ((23.44 * Math.PI) / 180) * Math.sin((2 * Math.PI * (284 + time.dayOfYear + 1)) / 365);
  const hourAngle = ((standardHour - 12.15) * 15 * Math.PI) / 180;
  const elevation =
    Math.sin(LATITUDE_RAD) * Math.sin(declination) + Math.cos(LATITUDE_RAD) * Math.cos(declination) * Math.cos(hourAngle);
  return Math.max(0, elevation) * monthly(CLEARNESS, time);
}

// ─── schedules of use ────────────────────────────────────────────────────────

/** Use of the space at each hour of the day, 0…1 of full use: [weekday, weekend]. */
const SCHEDULES: Record<UseKind, [number[], number[]]> = {
  // Guests: quiet overnight, a morning peak, a long evening.
  hotel: [
    [0.35, 0.3, 0.3, 0.3, 0.32, 0.45, 0.7, 0.9, 0.9, 0.75, 0.65, 0.65, 0.7, 0.65, 0.6, 0.62, 0.7, 0.82, 0.95, 1.0, 0.95, 0.85, 0.65, 0.45],
    [0.38, 0.32, 0.3, 0.3, 0.3, 0.38, 0.55, 0.78, 0.92, 0.9, 0.8, 0.75, 0.75, 0.7, 0.65, 0.65, 0.72, 0.85, 0.97, 1.0, 0.97, 0.9, 0.72, 0.5],
  ],
  // Homes: low overnight, a short morning peak, empty-ish working hours, a strong evening.
  residential: [
    [0.3, 0.26, 0.25, 0.25, 0.27, 0.38, 0.62, 0.75, 0.6, 0.45, 0.4, 0.4, 0.42, 0.4, 0.4, 0.45, 0.58, 0.8, 0.95, 1.0, 0.97, 0.85, 0.6, 0.4],
    [0.32, 0.28, 0.25, 0.25, 0.25, 0.3, 0.42, 0.6, 0.75, 0.8, 0.75, 0.72, 0.72, 0.68, 0.65, 0.66, 0.72, 0.85, 0.95, 1.0, 0.97, 0.88, 0.65, 0.42],
  ],
  // Grocery, open 7 am – 10 pm: stocking overnight, busiest after work.
  grocery: [
    [0.3, 0.28, 0.28, 0.3, 0.38, 0.5, 0.65, 0.78, 0.82, 0.82, 0.85, 0.92, 0.95, 0.9, 0.86, 0.88, 0.95, 1.0, 1.0, 0.92, 0.82, 0.7, 0.5, 0.35],
    [0.3, 0.28, 0.28, 0.3, 0.36, 0.46, 0.6, 0.75, 0.85, 0.92, 0.98, 1.0, 1.0, 0.98, 0.95, 0.93, 0.92, 0.9, 0.86, 0.8, 0.74, 0.65, 0.48, 0.34],
  ],
  // Shops, salons, bank: 10 am – 8 pm.
  retail: [
    [0.12, 0.12, 0.12, 0.12, 0.12, 0.12, 0.15, 0.22, 0.4, 0.7, 0.9, 0.95, 1.0, 0.98, 0.95, 0.95, 0.95, 0.92, 0.85, 0.7, 0.45, 0.22, 0.15, 0.12],
    [0.12, 0.12, 0.12, 0.12, 0.12, 0.12, 0.12, 0.15, 0.25, 0.5, 0.8, 0.92, 1.0, 1.0, 0.98, 0.95, 0.9, 0.8, 0.6, 0.4, 0.25, 0.15, 0.12, 0.12],
  ],
  // Garage and chargers follow the shoppers, with commuters at each end of the day.
  garage: [
    [0.08, 0.05, 0.05, 0.05, 0.08, 0.18, 0.4, 0.62, 0.7, 0.62, 0.6, 0.7, 0.8, 0.72, 0.66, 0.7, 0.85, 1.0, 0.95, 0.78, 0.58, 0.4, 0.22, 0.12],
    [0.1, 0.06, 0.05, 0.05, 0.06, 0.1, 0.2, 0.36, 0.55, 0.72, 0.86, 0.95, 1.0, 0.97, 0.92, 0.88, 0.85, 0.8, 0.7, 0.58, 0.45, 0.32, 0.2, 0.12],
  ],
};

/** Generated use of one kind of space at an instant, 0…1 of full use. */
export function generatedOccupancy(kind: UseKind, ms: number): number {
  const time = seattleTime(ms);
  const weekend = time.weekday === 0 || time.weekday === 6;
  const table = SCHEDULES[kind][weekend ? 1 : 0];
  const h = Math.floor(time.hour) % 24;
  const f = time.hour - Math.floor(time.hour);
  return table[h] * (1 - f) + table[(h + 1) % 24] * f;
}

/**
 * The model's inputs on a fixed grid: outdoor temperature, sun and use of the
 * space. Outdoor temperature is real wherever the weather source has it
 * (observed, then forecast) and generated everywhere else; every point says
 * which. Sun and schedules are always generated.
 */
import type { WeatherData } from '@/lib/realworld/types';
import { generatedOccupancy, generatedOutdoorF, generatedSolar } from './climate';
import { USE_KINDS, type InputOrigin, type ModelInputPoint, type ModelInputs, type SimulateOptions, type UseKind } from './types';

export const STEP_MINUTES = 15;
const HOUR = 3_600_000;
/** Two readings further apart than this are not joined: the gap is filled with generated values. */
const MAX_GAP_MS = 3 * HOUR;
/** The latest observation stands for this long before the forecast takes over. */
const HOLD_MS = HOUR;
/** How long the difference between real weather and the climate profile lingers in generated values. */
const ANOMALY_FADE_MS = 36 * HOUR;

interface Knot {
  t: number;
  f: number;
  origin: 'real' | 'forecast';
}

/** Real readings in time order: observations, the held latest observation, then the forecast. */
function knotsOf(weather: Pick<WeatherData, 'history' | 'forecast'> | null | undefined): Knot[] {
  if (!weather) return [];
  const read = (points: Array<{ time: string; tempF: number }> | undefined, origin: Knot['origin']): Knot[] =>
    (points ?? [])
      .map((p) => ({ t: new Date(p.time).getTime(), f: p.tempF, origin }))
      .filter((k) => Number.isFinite(k.t) && typeof k.f === 'number' && Number.isFinite(k.f))
      .sort((x, y) => x.t - y.t)
      .filter((k, i, all) => i === 0 || k.t > all[i - 1].t);
  const observed = read(weather.history, 'real');
  const knots = [...observed];
  let after = -Infinity;
  if (observed.length > 0) {
    const last = observed[observed.length - 1];
    knots.push({ t: last.t + HOLD_MS, f: last.f, origin: 'real' });
    after = last.t + HOLD_MS;
  }
  for (const k of read(weather.forecast, 'forecast')) if (k.t > after) knots.push(k);
  return knots;
}

function outdoorAt(t: number, knots: Knot[]): { f: number; origin: InputOrigin } {
  const climate = generatedOutdoorF(t);
  if (knots.length === 0) return { f: climate, origin: 'generated' };
  const anomaly = (k: Knot) => k.f - generatedOutdoorF(k.t);
  const first = knots[0];
  const last = knots[knots.length - 1];
  // Outside the real span: the climate profile, leaning towards the nearest real reading at first.
  if (t < first.t) return { f: climate + anomaly(first) * Math.exp(-(first.t - t) / ANOMALY_FADE_MS), origin: 'generated' };
  if (t > last.t) return { f: climate + anomaly(last) * Math.exp(-(t - last.t) / ANOMALY_FADE_MS), origin: 'generated' };
  let lo = 0;
  let hi = knots.length - 1;
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if (knots[mid].t <= t) lo = mid;
    else hi = mid;
  }
  const before = knots[lo];
  const next = knots[hi];
  if (t === before.t) return { f: before.f, origin: before.origin };
  if (knots.length === 1) return { f: before.f, origin: before.origin };
  const share = (t - before.t) / (next.t - before.t);
  if (next.t - before.t > MAX_GAP_MS) {
    // A hole in the real series: generated, tied to the readings on both sides.
    return { f: climate + anomaly(before) * (1 - share) + anomaly(next) * share, origin: 'generated' };
  }
  return { f: before.f + (next.f - before.f) * share, origin: next.origin === 'forecast' ? 'forecast' : 'real' };
}

export interface BuildInputsArgs {
  /** First and last instants, epoch ms; both are snapped down to the grid. */
  fromMs: number;
  toMs: number;
  /** Real weather when the source answered; null or undefined to generate everything. */
  weather?: Pick<WeatherData, 'history' | 'forecast'> | null;
  stepMinutes?: number;
}

/** Inputs for every grid step from `fromMs` to `toMs` inclusive. Pure and deterministic. */
export function buildInputs({ fromMs, toMs, weather, stepMinutes = STEP_MINUTES }: BuildInputsArgs): ModelInputs {
  const step = stepMinutes * 60_000;
  const start = Math.floor(fromMs / step) * step;
  const end = Math.floor(toMs / step) * step;
  const knots = knotsOf(weather);
  const points: ModelInputPoint[] = [];
  for (let t = start; t <= end; t += step) {
    const outdoor = outdoorAt(t, knots);
    const occupancy = {} as Record<UseKind, number>;
    for (const kind of USE_KINDS) occupancy[kind] = generatedOccupancy(kind, t);
    points.push({ t, outdoorF: outdoor.f, origin: outdoor.origin, solar: generatedSolar(t), occupancy });
  }
  return { stepMinutes, points, scheduleOrigin: 'generated' };
}

/**
 * The same inputs with a caller's changes applied: another outdoor temperature
 * and/or scaled use of the space. A point whose temperature was replaced or
 * shifted is no longer real, so its origin becomes 'generated'.
 */
export function overrideInputs(
  inputs: ModelInputs,
  { outdoorF, outdoorOffsetF, occupancyScale }: Pick<SimulateOptions, 'outdoorF' | 'outdoorOffsetF' | 'occupancyScale'>,
): ModelInputs {
  if (outdoorF === undefined && !outdoorOffsetF && occupancyScale === undefined) return inputs;
  const scaleOf = (kind: UseKind) =>
    occupancyScale === undefined ? 1 : typeof occupancyScale === 'number' ? occupancyScale : occupancyScale[kind] ?? 1;
  const points = inputs.points.map((p, i) => {
    const replaced = outdoorF === undefined ? p.outdoorF : typeof outdoorF === 'number' ? outdoorF : outdoorF(p, i);
    const temp = replaced + (outdoorOffsetF ?? 0);
    const occupancy = {} as Record<UseKind, number>;
    for (const kind of USE_KINDS) occupancy[kind] = Math.min(1.5, Math.max(0, p.occupancy[kind] * scaleOf(kind)));
    return { ...p, outdoorF: temp, origin: temp === p.outdoorF ? p.origin : ('generated' as const), occupancy };
  });
  return { ...inputs, points };
}

export interface OriginSummary {
  real: number;
  forecast: number;
  generated: number;
  /** 'real' when no point is generated, 'generated' when none is real or forecast, otherwise 'mixed'. */
  overall: 'real' | 'mixed' | 'generated';
}

export function summariseOrigins(points: Array<Pick<ModelInputPoint, 'origin'>>): OriginSummary {
  const count = { real: 0, forecast: 0, generated: 0 };
  for (const p of points) count[p.origin]++;
  const overall = count.generated === 0 && points.length > 0 ? 'real' : count.real + count.forecast === 0 ? 'generated' : 'mixed';
  return { ...count, overall };
}

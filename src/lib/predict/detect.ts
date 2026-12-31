/**
 * Early-warning detection: expected versus actual. Pure.
 *
 * For every analog point that is reporting and has no alert, the residual
 * (actual − expected) of the latest samples is examined. Nothing is reported
 * while the reading is inside its normal band. Once it has stayed outside the
 * band on one side, a robust trend is fitted to the residual:
 *
 *  - a significant, steady trend away from expected is a DRIFT; it is projected
 *    forward on top of the expected shape of the hours ahead to say when the
 *    alarm limit on that side will be reached;
 *  - a deviation that persists without a trend is OFF-EXPECTED (no time is given).
 *
 * Plant-level aggregates are deliberately not compared with the behaviour
 * model (`src/lib/model`): the model's electric demand is calibrated to the
 * block's yearly energy report, the panel sensors to their own ratings — the
 * two are on different bases, so their difference or ratio says nothing about
 * a fault, and the ratio against its own recent baseline would only repeat
 * what the per-point check below already sees.
 */
import { SensorType } from '@/types';
import type { BuildingConfig, SensorConfig } from '@/lib/buildingSchema';
import type { BuildingSeries } from '@/lib/monitoring/series';
import { sensorLimits } from '@/components/monitoring/sensorLimits';
import { historyExpected, profileExpected, type ExpectedModel } from './expected';
import { describe } from './text';
import { fitTrend, robustSpread } from './trend';
import type { Confidence, Prediction, PredictionKind, PredictionLimit } from './types';

/** Thresholds. Tuned so that healthy telemetry never raises a warning (tests/predict-healthy.test.ts). */
export const PREDICT = {
  /** The trend is fitted over at most this many of the newest samples (3 h). */
  fitSteps: 36,
  /** Persistence: at least this many consecutive samples outside the band on one side (10 min span). */
  minRun: 3,
  /** From this many samples on (25 min span) the trend is tested statistically; below it must be strictly monotone. */
  steadyRun: 6,
  /** Mann–Kendall z a steady trend must reach (one-sided p ≈ 0.0005). */
  minZ: 3.3,
  /** … and the change it explains must stand this many times above the scatter of the readings around the trend line. */
  minTrendToScatter: 5,
  /** The change the trend explains over the fitted samples must be at least this many band half-widths … */
  minTrendBands: 1,
  /** … (2 — the whole band width, more than noise alone can produce — for a short, strictly monotone run) … */
  minTrendBandsShort: 2,
  /**
   * … and at least this share of the deviation — a step that merely wobbles is
   * not a drift. (Not asked of a drift older than the fitted three hours: its
   * beginning is simply no longer among the fitted samples.)
   */
  minTrendShare: 0.5,
  /** The largest change between two consecutive readings may be at most this share of the whole change: a step is not a drift. */
  maxStepShare: 0.6,
  /** A reading within this many band half-widths of expected (on the side of the deviation) counts as "at expected". */
  quietBands: 0.25,
  /** A deviation without a trend is reported once it has persisted this long (30 min span) … */
  offRun: 7,
  /** … at this many band half-widths from expected. */
  offBands: 2,
  /** Look-ahead: a limit further away than this is not reported as a time. */
  horizonHours: 48,
  /** The time range assumes the rate may be off by at least this factor either way. */
  rateMargin: 1.25,
  /** Confidence `high`: at least this many samples (1 h) and this z. */
  highRun: 13,
  highZ: 3.5,
} as const;

const HOUR_MS = 3_600_000;
const EPS = 1e-9;

/** Points whose value is a physical quantity that can drift. Status, counts and car load are not. */
export function isPredictable(sensor: Pick<SensorConfig, 'type' | 'unit'>): boolean {
  if (sensor.unit === 'status') return false;
  return (
    sensor.type === SensorType.HVAC ||
    sensor.type === SensorType.ELECTRICAL ||
    sensor.type === SensorType.WATER ||
    sensor.type === SensorType.GAS
  );
}

export interface SensorSamples {
  sensor: SensorConfig;
  /** Grid samples, `NaN` = missing. */
  values: Float64Array;
  count: number;
  start: number;
  step: number;
  /** The clock the time-to-limit is counted from (≥ the last grid sample). */
  now: number;
  /** Reading at `now`, when there is one past the grid. */
  live?: number;
  model: ExpectedModel;
}

/** The numbers of one early warning, before it is given a place and words. */
export interface Finding {
  kind: PredictionKind;
  actual: number;
  expected: number;
  band: { low: number; high: number };
  residual: number;
  slopePerHour: number;
  limit?: PredictionLimit;
  etaHours?: number;
  etaRangeHours?: [number, number | null];
  /** Epoch ms. */
  startedAt: number;
  /** Consecutive samples outside the band. */
  run: number;
  confidence: Confidence;
  /** Residual fitted at the last sample and the index of that sample — the anchor of the projection. */
  anchor: { index: number; residual: number };
}

/**
 * Hours from sample `last` until expected(t) + residual + slope·t crosses `limit`.
 * `null` when it does not within `maxHours`.
 */
export function hoursToLimit(
  model: ExpectedModel,
  last: number,
  residual: number,
  slopePerHour: number,
  limit: PredictionLimit,
  stepMs: number,
  maxHours: number,
): number | null {
  const stepHours = stepMs / HOUR_MS;
  const beyond = (v: number) => (limit.direction === 'above' ? v >= limit.value - EPS : v <= limit.value + EPS);
  let shape = model.at(last)?.expected ?? NaN;
  if (Number.isNaN(shape)) return null;
  let previous = shape + residual;
  if (beyond(previous)) return 0;
  const steps = Math.ceil(maxHours / stepHours);
  for (let j = 1; j <= steps; j++) {
    const e = model.at(last + j);
    if (e) shape = e.expected; // a gap in the expected shape: carry the last known value
    const projected = shape + residual + slopePerHour * j * stepHours;
    if (beyond(projected)) {
      const fraction = projected !== previous ? (limit.value - previous) / (projected - previous) : 1;
      return (j - 1 + Math.min(1, Math.max(0, fraction))) * stepHours;
    }
    previous = projected;
  }
  return null;
}

/** Examine one point. `null` = nothing to report. */
export function detectSensor(input: SensorSamples): Finding | null {
  const { sensor, values, count, start, step, model } = input;
  const last = count - 1;
  const actual = values[last];
  // Offline points are the alert engine's business.
  if (last < PREDICT.minRun || Number.isNaN(actual)) return null;
  if (input.live !== undefined && Number.isNaN(input.live)) return null;

  // So are points at or past a limit.
  const limits = sensorLimits(sensor);
  for (const l of limits) {
    for (const v of input.live !== undefined ? [actual, input.live] : [actual]) {
      if (l.direction === 'above' ? v >= l.value - EPS : v <= l.value + EPS) return null;
    }
  }

  const now = model.at(last);
  if (!now) return null;
  if (actual <= now.high + EPS && actual >= now.low - EPS) return null;
  const dir = actual > now.high ? 1 : -1;

  // Persistence: how long has it been outside the band on this side, without a break?
  let runStart = last;
  for (let k = last - 1; k >= 0; k--) {
    const e = model.at(k);
    const v = values[k];
    if (!e || Number.isNaN(v)) break;
    if (dir > 0 ? v <= e.high + EPS : v >= e.low - EPS) break;
    runStart = k;
  }
  const run = last - runStart + 1;
  if (run < PREDICT.minRun) return null;

  // Where the deviation grew from: the last reading before the run that still sat at its expected value.
  const edge = Math.max(EPS, dir > 0 ? now.high - now.expected : now.expected - now.low);
  let quiet = runStart;
  for (let k = runStart - 1; k >= Math.max(0, runStart - 2 * PREDICT.fitSteps); k--) {
    const e = model.at(k);
    quiet = k;
    if (!e || Number.isNaN(values[k]) || (values[k] - e.expected) * dir <= PREDICT.quietBands * edge) break;
  }

  // Robust trend of the residual over the run (its newest three hours). A slow
  // drift spends a long time inside the band before it leaves it: those
  // readings, back to the quiet one, are part of the same movement and are
  // fitted with the run once there are enough of them for the trend test.
  const reach = Math.max(quiet + 1, last - PREDICT.fitSteps);
  const from = last - reach + 1 >= PREDICT.steadyRun ? reach : Math.max(runStart, last - PREDICT.fitSteps);
  const xs: number[] = [];
  const ys: number[] = [];
  for (let k = from; k <= last; k++) {
    xs.push(((k - last) * step) / HOUR_MS);
    ys.push(values[k] - model.at(k)!.expected);
  }
  const fit = fitTrend(xs, ys);
  if (!fit) return null;

  const residual = actual - now.expected;
  const fitted = fit.valueAtEnd;
  const spanHours = -xs[0];
  const explained = Math.abs(fit.slope) * spanHours;
  const steady = fit.n >= PREDICT.steadyRun;
  // A drift is gradual: no single step between two readings makes up most of the change.
  let jump = 0;
  for (let k = 1; k < ys.length; k++) jump = Math.max(jump, Math.abs(ys[k] - ys[k - 1]));
  const gradual = jump <= PREDICT.maxStepShare * Math.abs(ys[ys.length - 1] - ys[0]) + EPS;
  const scatter = robustSpread(ys.map((y, k) => y - (fitted + fit.slope * xs[k])));
  const drifting =
    gradual &&
    fit.slope * dir > 0 &&
    (steady
      ? fit.z * dir >= PREDICT.minZ && explained >= PREDICT.minTrendToScatter * scatter && explained >= PREDICT.minTrendBands * edge
      : fit.monotone === dir && Math.min(explained, Math.abs(ys[ys.length - 1] - ys[0])) > PREDICT.minTrendBandsShort * edge) &&
    (from <= last - PREDICT.fitSteps || explained >= PREDICT.minTrendShare * Math.abs(fitted));

  const towards = limits
    .filter((l) => l.direction === (dir > 0 ? 'above' : 'below'))
    .sort((a, b) => (dir > 0 ? a.value - b.value : b.value - a.value))[0];
  const limit: PredictionLimit | undefined = towards && { value: towards.value, direction: towards.direction, label: towards.label };
  const sinceLast = Math.max(0, input.now - (start + last * step)) / HOUR_MS;
  const base = {
    actual,
    expected: now.expected,
    band: { low: now.low, high: now.high },
    residual,
    ...(limit ? { limit } : {}),
    run,
    anchor: { index: last, residual: fitted },
  };

  // When did it begin? At the quiet reading — or, for a drift, where its trend line meets zero if that is later.
  const runStartMs = start + runStart * step;
  const quietMs = start + quiet * step;

  if (drifting) {
    const zeroMs = start + last * step - (Math.abs(fitted) / Math.abs(fit.slope)) * HOUR_MS;
    const startedAt = Math.min(runStartMs, Math.max(quietMs, zeroMs));
    const confidence: Confidence =
      fit.n >= PREDICT.highRun && fit.z * dir >= PREDICT.highZ ? 'high' : steady ? 'medium' : 'low';
    const kind: PredictionKind = dir > 0 ? 'drifting-up' : 'drifting-down';
    if (limit) {
      const eta = hoursToLimit(model, last, fitted, fit.slope, limit, step, PREDICT.horizonHours);
      if (eta !== null) {
        // The rate may be off: at least ± 25 %, more when the pairwise slopes disagree.
        const fast = dir > 0 ? Math.max(fit.slopeHigh, fit.slope * PREDICT.rateMargin) : Math.min(fit.slopeLow, fit.slope * PREDICT.rateMargin);
        const slow = dir > 0 ? Math.min(fit.slopeLow, fit.slope / PREDICT.rateMargin) : Math.max(fit.slopeHigh, fit.slope / PREDICT.rateMargin);
        const soonest = hoursToLimit(model, last, fitted, fast, limit, step, PREDICT.horizonHours) ?? eta;
        const latest = slow * dir > 0 ? hoursToLimit(model, last, fitted, slow, limit, step, 2 * PREDICT.horizonHours) : null;
        const shift = (h: number) => Math.max(0, h - sinceLast);
        return {
          ...base,
          kind,
          slopePerHour: fit.slope,
          etaHours: shift(eta),
          etaRangeHours: [shift(Math.min(soonest, eta)), latest === null ? null : shift(Math.max(latest, eta))],
          startedAt,
          confidence,
        };
      }
    }
    // Drifting, but towards no limit (or one more than two days away): worth a line only once it is well off.
    if (run >= PREDICT.offRun && Math.abs(fitted) >= PREDICT.offBands * edge) {
      return { ...base, kind, slopePerHour: fit.slope, startedAt, confidence: confidence === 'high' ? 'medium' : confidence };
    }
    return null;
  }

  if (run >= PREDICT.offRun && Math.abs(fitted) >= PREDICT.offBands * edge) {
    return {
      ...base,
      kind: 'off-expected',
      slopePerHour: 0,
      startedAt: Math.min(runStartMs, quietMs + step),
      confidence: run >= PREDICT.highRun ? 'medium' : 'low',
    };
  }
  return null;
}

export interface PredictOptions {
  /** Evaluation clock (epoch ms); defaults to the series' live time or its last sample. */
  now?: number;
  /** Sensors that already have an alert: never reported. */
  exclude?: ReadonlySet<string>;
}

/** The expected model of one sensor of a series: profile for generated sensors, history for real ones. */
export function expectedModelFor(sensor: SensorConfig, series: BuildingSeries): ExpectedModel | null {
  const values = series.values.get(sensor.id);
  if (series.realSensorIds.has(sensor.id)) {
    return values ? historyExpected(values, series.count, sensor) : null;
  }
  return profileExpected(sensor, series.start, series.step);
}

/** Order: soonest projected crossing first, then the largest deviation (in band half-widths). */
function rank(a: Prediction, b: Prediction): number {
  const ea = a.etaHours ?? Infinity;
  const eb = b.etaHours ?? Infinity;
  if (ea !== eb) return ea - eb;
  const size = (p: Prediction) => Math.abs(p.residual) / Math.max(EPS, (p.band.high - p.band.low) / 2);
  return size(b) - size(a) || a.sensorId.localeCompare(b.sensorId);
}

/**
 * Early warnings for a building from the series the alert engine evaluates
 * (simulation overlay and real readings included).
 */
export function predictBuilding(
  building: BuildingConfig,
  series: BuildingSeries,
  options: PredictOptions = {},
): { predictions: Prediction[]; evaluated: number } {
  const now = options.now ?? series.live?.time ?? series.end;
  const structures = new Map((building.structures ?? []).map((s) => [s.id, s.name]));
  const predictions: Prediction[] = [];
  let evaluated = 0;
  for (const floor of building.floors) {
    for (const sensor of floor.sensors) {
      if (!isPredictable(sensor) || options.exclude?.has(sensor.id)) continue;
      const values = series.values.get(sensor.id);
      if (!values) continue;
      const real = series.realSensorIds.has(sensor.id);
      const reporting = series.reporting?.get(sensor.id);
      if (reporting && !(reporting.gapMs[series.count - 1] < reporting.offlineAfterMs)) continue;
      const model = expectedModelFor(sensor, series);
      if (!model) continue;
      evaluated++;
      const finding = detectSensor({
        sensor, values, count: series.count, start: series.start, step: series.step, now, model,
        ...(series.live && series.live.values.has(sensor.id) ? { live: series.live.values.get(sensor.id)! } : {}),
      });
      if (!finding) continue;
      const structureName = floor.structureId ? structures.get(floor.structureId) : undefined;
      const { anchor: _anchor, run: _run, startedAt, ...numbers } = finding;
      void _anchor;
      void _run;
      // Tidy numbers for the wire: readings to 3 decimals, hours to 2.
      const r3 = (v: number) => Math.round(v * 1000) / 1000;
      const r2 = (v: number) => Math.round(v * 100) / 100;
      numbers.actual = r3(numbers.actual);
      numbers.expected = r3(numbers.expected);
      numbers.band = { low: r3(numbers.band.low), high: r3(numbers.band.high) };
      numbers.residual = r3(numbers.residual);
      numbers.slopePerHour = r3(numbers.slopePerHour);
      if (numbers.etaHours !== undefined) numbers.etaHours = r2(numbers.etaHours);
      if (numbers.etaRangeHours) numbers.etaRangeHours = [r2(numbers.etaRangeHours[0]), numbers.etaRangeHours[1] === null ? null : r2(numbers.etaRangeHours[1])];
      const partial: Omit<Prediction, 'reason' | 'summary'> = {
        sensorId: sensor.id,
        sensorName: sensor.name,
        sensorType: sensor.type,
        unit: sensor.unit,
        floorId: floor.id,
        floorName: floor.name,
        ...(floor.structureId ? { structureId: floor.structureId } : {}),
        ...(structureName ? { structureName } : {}),
        ...numbers,
        ...(finding.etaHours !== undefined ? { breachAt: new Date(now + finding.etaHours * HOUR_MS).toISOString() } : {}),
        startedAt: new Date(startedAt).toISOString(),
        origin: real ? 'real' : 'test',
        expectedBasis: model.basis,
        expectedDetail: model.detail,
      };
      predictions.push({ ...partial, ...describe(partial, finding.run * series.step, now) });
    }
  }
  predictions.sort(rank);
  return { predictions, evaluated };
}

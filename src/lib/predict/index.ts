/**
 * Early warnings from expected-versus-actual. See README "Early warnings".
 *
 *   predictBuilding(building, series)      → the warnings for a building
 *   expectedSeries(building, series, …)    → expected line + band (+ projection) for one sensor's chart
 *
 * Everything here is pure and advisory: nothing reads or writes the alert registry.
 */
import type { BuildingConfig, SensorConfig } from '@/lib/buildingSchema';
import type { BuildingSeries } from '@/lib/monitoring/series';
import { PREDICT, detectSensor, expectedModelFor } from './detect';
import { PROFILE_DETAIL, profileExpectedAt } from './expected';
import type { ExpectedSeriesPoint, ExpectedSeriesResponse, Prediction } from './types';

export * from './types';
export { PREDICT, detectSensor, expectedModelFor, hoursToLimit, isPredictable, predictBuilding } from './detect';
export type { Finding, PredictOptions, SensorSamples } from './detect';
export { EXPECTED, bandFloor, historyExpected, profileExpected, profileExpectedAt } from './expected';
export type { ExpectedModel, ExpectedPoint } from './expected';
export { fitTrend, median, quantile, robustSpread } from './trend';
export type { TrendFit } from './trend';
export { describe, etaText, formatHours, formatHoursRange, formatRate, formatReading, predictionParts } from './text';

const HOUR_MS = 3_600_000;
/** Most points one expected-series response may carry. */
export const MAX_EXPECTED_POINTS = 2000;
/** From this interval on a point stands for its whole interval (as `/api/telemetry` does). */
const BUCKET_FROM_MS = 30 * 60_000;

function findSensor(building: BuildingConfig, sensorId: string): SensorConfig | null {
  for (const floor of building.floors) {
    const s = floor.sensors.find((x) => x.id === sensorId);
    if (s) return s;
  }
  return null;
}

/**
 * The expected line and normal band of one sensor between `from` and `to`,
 * for a chart. Generated sensors have one for any time; real sensors only
 * where their own history in the series window supports it. When the sensor
 * has an early warning (pass the building's `predictions`), the projected path
 * to the limit comes with it.
 */
export function expectedSeries(
  building: BuildingConfig,
  series: BuildingSeries,
  sensorId: string,
  from: number,
  to: number,
  intervalMs: number,
  predictions: Prediction[] = [],
  /** The clock the predictions were made at. */
  now: number = series.live?.time ?? series.end,
): ExpectedSeriesResponse | null {
  const sensor = findSensor(building, sensorId);
  if (!sensor) return null;
  const real = series.realSensorIds.has(sensorId);
  const base = { buildingId: building.id, sensorId, origin: real ? ('real' as const) : ('test' as const) };
  if (sensor.unit === 'status') return { ...base, basis: null, detail: 'status points have no expected value', points: [] };
  const step = Math.max(intervalMs, Math.ceil((to - from) / (MAX_EXPECTED_POINTS - 1)), 60_000);
  const points: ExpectedSeriesPoint[] = [];
  const round = (v: number) => Math.round(v * 1000) / 1000;
  const model = expectedModelFor(sensor, series);

  if (!real) {
    const at = profileExpectedAt(sensor);
    const sub = step >= BUCKET_FROM_MS ? series.step : step;
    for (let t = from; t <= to; t += step) {
      // A wide point covers every 5-minute sample of its interval.
      let low = Infinity, high = -Infinity, sum = 0, n = 0;
      for (let u = t; u < t + step && (u <= to || n === 0); u += sub) {
        const e = at(u);
        low = Math.min(low, e.low);
        high = Math.max(high, e.high);
        sum += e.expected;
        n++;
      }
      points.push({ timestamp: new Date(t).toISOString(), expected: round(sum / n), low: round(low), high: round(high) });
    }
  } else if (model) {
    for (let t = from; t <= to; t += step) {
      const i = Math.round((t - series.start) / series.step);
      if (i < 0) continue;
      const e = model.at(i);
      if (e) points.push({ timestamp: new Date(t).toISOString(), expected: round(e.expected), low: round(e.low), high: round(e.high) });
    }
  }

  const response: ExpectedSeriesResponse = {
    ...base,
    basis: real ? (model ? 'history' : null) : 'profile',
    detail: real ? model?.detail ?? "not enough of this sensor's own history yet to say what is expected" : PROFILE_DETAIL,
    points,
  };

  const prediction = predictions.find((p) => p.sensorId === sensorId);
  if (prediction) {
    response.prediction = prediction;
    const values = series.values.get(sensorId);
    if (model && values && prediction.etaHours !== undefined) {
      // The same fit the warning came from, replayed to draw its path to the limit.
      const finding = detectSensor({ sensor, values, count: series.count, start: series.start, step: series.step, model, now });
      if (finding && finding.etaHours !== undefined) {
        const last = finding.anchor.index;
        const lastMs = series.start + last * series.step;
        const hours = Math.min(PREDICT.horizonHours, finding.etaHours + (now - lastMs) / HOUR_MS);
        const steps = Math.max(1, Math.ceil((hours * HOUR_MS) / series.step));
        const every = Math.max(1, Math.ceil(steps / 240));
        const projection: Array<{ timestamp: string; value: number }> = [];
        let shape = finding.expected;
        for (let j = 0; j <= steps; j++) {
          const e = model.at(last + j);
          if (e) shape = e.expected;
          if (j % every !== 0 && j !== steps) continue;
          projection.push({
            timestamp: new Date(lastMs + j * series.step).toISOString(),
            value: round(shape + finding.anchor.residual + (finding.slopePerHour * j * series.step) / HOUR_MS),
          });
        }
        response.projection = projection;
      }
    }
  }
  return response;
}

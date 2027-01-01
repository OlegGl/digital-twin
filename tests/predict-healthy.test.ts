/**
 * Early warnings — no false positives. With no fault anywhere, no point may
 * ever be reported, at any time of day, on any day. The most important test
 * of the feature: an early-warning list that cries wolf is worse than none.
 */
import { describe, expect, it } from 'vitest';
import { buildSeries } from '@/lib/monitoring/series';
import { expectedModelFor, isPredictable, predictBuilding } from '@/lib/predict';
import { DAY, DAY0, HOUR, MIN, cascade, newmark, westlake } from './helpers';

describe('healthy telemetry raises no early warning', () => {
  it('2200 Westlake: all 510 sensors, 7 days, every 47 minutes (217 evaluations) → zero', () => {
    let evaluations = 0;
    let evaluated = 0;
    const found: string[] = [];
    for (let d = 0; d < 7; d++) {
      for (let m = 0; m < 24 * 60; m += 47) {
        // Off the grid on purpose: "now" is rarely on a 5-minute mark.
        const now = DAY0 + d * DAY + m * MIN + 83_000;
        const result = predictBuilding(westlake, buildSeries(westlake, now));
        evaluations++;
        evaluated = result.evaluated;
        for (const p of result.predictions) found.push(`${new Date(now).toISOString()} ${p.summary}`);
      }
    }
    expect(evaluations).toBe(217);
    // Every analog point takes part: HVAC 128 + electrical 71 + water 58 + gas 8.
    expect(evaluated).toBe(265);
    expect(found).toEqual([]);
  });

  it('every 5-minute step of one whole day → zero', () => {
    const found: string[] = [];
    for (let m = 0; m < 24 * 60; m += 5) {
      const now = DAY0 + 2 * DAY + m * MIN;
      for (const p of predictBuilding(westlake, buildSeries(westlake, now)).predictions) found.push(p.summary);
    }
    expect(found).toEqual([]);
  });

  it('Newmark Tower: all its analog points, 7 days, every 53 minutes → zero', () => {
    const found: string[] = [];
    let evaluated = 0;
    for (let m = 0; m < 7 * 24 * 60; m += 53) {
      const now = DAY0 + m * MIN + 41_000;
      const result = predictBuilding(newmark, buildSeries(newmark, now));
      evaluated = result.evaluated;
      for (const p of result.predictions) found.push(`${new Date(now).toISOString()} ${p.summary}`);
    }
    expect(evaluated).toBeGreaterThan(100);
    expect(found).toEqual([]);
  });

  it('a second building (Cascade Commons fixture), 3 days, every 61 minutes → zero', () => {
    const found: string[] = [];
    for (let m = 0; m < 3 * 24 * 60; m += 61) {
      for (const p of predictBuilding(cascade, buildSeries(cascade, DAY0 + m * MIN + 7_000)).predictions) found.push(p.summary);
    }
    expect(found).toEqual([]);
  });

  it('with margin: a warning needs 3 consecutive readings outside the band — healthy readings never leave it at all', () => {
    // 4 windows × 577 samples × every sensor that has an expected value (all 510, not only the analog ones).
    let samples = 0;
    let outside = 0;
    let closest = Infinity;
    for (const now of [DAY0 + 5 * HOUR, DAY0 + DAY + 11 * HOUR, DAY0 + 3 * DAY + 17.5 * HOUR, DAY0 + 6 * DAY + 23 * HOUR]) {
      const series = buildSeries(westlake, now);
      for (const floor of westlake.floors) {
        for (const sensor of floor.sensors) {
          const model = expectedModelFor(sensor, series)!;
          const values = series.values.get(sensor.id)!;
          for (let i = 0; i < series.count; i++) {
            const e = model.at(i)!;
            samples++;
            if (values[i] > e.high + 1e-9 || values[i] < e.low - 1e-9) outside++;
            if (isPredictable(sensor)) {
              // How much of the band is left, as a share of its half-width (0 = on the edge).
              const half = (e.high - e.low) / 2;
              closest = Math.min(closest, Math.min(e.high - values[i], values[i] - e.low) / half);
            }
          }
        }
      }
    }
    expect(samples).toBe(4 * 577 * 510);
    expect(outside).toBe(0);
    expect(closest).toBeGreaterThanOrEqual(0);
  });
});

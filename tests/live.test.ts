/**
 * Spec §7 step 7: recovery is visible at once. Besides the 5-minute grid the
 * engine looks at the live reading at "now": it may END an episode (and is the
 * current value) but never starts one or counts toward a sustained run, so
 * alert ids stay tied to the grid.
 */
import { describe, expect, it } from 'vitest';
import { createTelemetrySampler } from '@/data/telemetry';
import { detectAlerts } from '@/lib/monitoring/engine';
import { SCENARIOS, startScenario, stopScenario } from '@/lib/monitoring/scenarios';
import { buildSeries, gridFloor } from '@/lib/monitoring/series';
import type { SimulationState } from '@/lib/monitoring/types';
import { DAY0, evaluate, findSensor, floorOnly, HOUR, MIN, TIMES_OF_DAY, westlake } from './helpers';

// Wall clocks that are not on the 5-minute grid.
const CLOCKS = TIMES_OF_DAY.map(([label, offset]) => [label, DAY0 + offset + 2 * MIN + 13_417] as const);

describe('live reading', () => {
  it('healthy buildings stay at zero alerts at off-grid clocks', () => {
    for (const [, now] of CLOCKS) expect(evaluate(westlake, now)).toEqual([]);
  });

  for (const [label, now] of CLOCKS) {
    describe(`at ${label} + 2 min 13 s`, () => {
      for (const scenario of SCENARIOS) {
        it(`${scenario.id}: stays active while the fault runs; cleared the moment it is repaired`, () => {
          const small = floorOnly(westlake, scenario.sensorId);
          const sim = startScenario({}, scenario.id, now);
          const [before] = evaluate(small, now, sim);
          expect(before.condition).toBe('active');
          expect(before.severity).toBe(scenario.expectedSeverity);
          // A few seconds later, nothing repaired: still active.
          expect(evaluate(small, now + 9_000, sim)[0].condition).toBe('active');

          // Repaired 40 s after the start; the very next evaluation (same instant) sees it.
          const repairedAt = now + 40_000;
          const stopped = stopScenario(sim, scenario.id, repairedAt);
          for (const at of [repairedAt, repairedAt + 1, repairedAt + 10_000]) {
            const alerts = evaluate(small, at, stopped);
            expect(alerts).toHaveLength(1);
            const [alert] = alerts;
            expect(alert.id).toBe(before.id);
            expect(alert.condition, `evaluated ${at - repairedAt} ms after repair`).toBe('cleared');
            expect(alert.clearedAt).toBe(new Date(at).toISOString());
            expect(alert.severity).toBe(before.severity);
            expect(alert.startedAt).toBe(before.startedAt);
            expect(alert.detectedAt).toBe(before.detectedAt);
            // The current value is the live, healthy reading.
            const { sensor } = findSensor(westlake, scenario.sensorId);
            expect(alert.currentValue).toBe(createTelemetrySampler(sensor.id, sensor.type, sensor)(at));
          }
          // Whole building: still exactly one alert, and it is the cleared one.
          const whole = evaluate(westlake, repairedAt + 1_000, stopped);
          expect(whole.map((a) => `${a.id} ${a.condition}`)).toEqual([`${before.id} cleared`]);
          // Once the grid catches up the alert is the same one, still cleared.
          const later = evaluate(small, repairedAt + 20 * MIN, stopped);
          expect(later.map((a) => `${a.id} ${a.condition}`)).toEqual([`${before.id} cleared`]);
        });

        it(`${scenario.id}: the current value of an active alert is the live reading`, () => {
          const small = floorOnly(westlake, scenario.sensorId);
          const sim = startScenario({}, scenario.id, now);
          const { sensor } = findSensor(westlake, scenario.sensorId);
          const [alert] = evaluate(small, now, sim);
          expect(alert.currentValue).toBe(createTelemetrySampler(sensor.id, sensor.type, sensor, sim)(now));
        });
      }
    });
  }

  it('never starts an episode: a fault that began after the last grid sample is not an alert yet', () => {
    const grid = DAY0 + 14 * HOUR;
    const now = grid + 4 * MIN; // next grid sample is one minute away
    for (const id of ['fire-alarm', 'gas-leak', 'power-loss', 'elevator-entrapment'] as const) {
      const sim: SimulationState = { [id]: { startedAt: grid + MIN } }; // onset 3 minutes ago
      const series = buildSeries(westlake, now, sim);
      const scenario = SCENARIOS.find((s) => s.id === id)!;
      // The live reading does show the fault…
      expect(series.live!.values.get(scenario.sensorId)).not.toBe(buildSeries(westlake, now).live!.values.get(scenario.sensorId));
      // …but only grid samples raise alerts.
      expect(detectAlerts(westlake, series), id).toEqual([]);
    }
    // The fire alarm is raised by the next grid sample, with a grid-aligned id.
    const [fire] = evaluate(westlake, grid + 5 * MIN, { 'fire-alarm': { startedAt: grid + MIN } });
    expect(fire.startedAt).toBe(new Date(grid + 5 * MIN).toISOString());
  });

  it('never counts toward a sustained run', () => {
    // Overload needs six grid samples (30 min). Onset on the grid; five samples + a live one is not enough.
    const onset = DAY0 + 9 * HOUR;
    const sim: SimulationState = { 'electrical-overload': { startedAt: onset } };
    const small = floorOnly(westlake, 'w22-rtl-f201-elec-1');
    expect(evaluate(small, onset + 20 * MIN, sim)).toEqual([]); // 5 grid samples
    expect(evaluate(small, onset + 24 * MIN + 59_000, sim)).toEqual([]); // 5 grid samples + live
    expect(evaluate(small, onset + 25 * MIN, sim)).toHaveLength(1); // 6th grid sample
    // Same for the offline gap: 2 missing grid samples + a missing live reading is not 15 min.
    const off: SimulationState = { 'sensor-offline': { startedAt: onset } };
    const garage = floorOnly(westlake, 'w22-gar-p2-fire-3');
    expect(evaluate(garage, onset + 9 * MIN + 59_000, off)).toEqual([]);
    expect(evaluate(garage, onset + 10 * MIN, off)).toHaveLength(1);
  });

  it('ids and start / detection times do not depend on where "now" falls between grid samples', () => {
    const base = DAY0 + 18 * HOUR + 30 * MIN;
    let sim: SimulationState = {};
    for (const s of SCENARIOS) sim = startScenario(sim, s.id, base);
    const key = (now: number) => evaluate(westlake, now, sim).map((a) => `${a.id}|${a.detectedAt}|${a.severity}`).sort();
    const onGrid = key(base);
    expect(onGrid).toHaveLength(10);
    for (const offset of [1, 999, 60_000, 4 * MIN + 59_999]) {
      expect(gridFloor(base + offset)).toBe(base);
      expect(key(base + offset), `+${offset} ms`).toEqual(onGrid);
    }
  });

  it('a live reading that still meets the rule does not clear a predicted alert', () => {
    for (const id of ['chiller-degradation', 'refrigeration-loss'] as const) {
      const scenario = SCENARIOS.find((s) => s.id === id)!;
      const small = floorOnly(westlake, scenario.sensorId);
      const onset = DAY0 + 6 * HOUR;
      const sim: SimulationState = { [id]: { startedAt: onset } };
      // Step through the predicted phase at off-grid clocks.
      const from = id === 'chiller-degradation' ? 5 * HOUR : 20 * MIN;
      const to = id === 'chiller-degradation' ? 9 * HOUR : 40 * MIN;
      const step = id === 'chiller-degradation' ? 17 * MIN : 3 * MIN;
      for (let t = from; t <= to; t += step) {
        const alerts = evaluate(small, onset + t + 7_000, sim);
        expect(alerts.map((a) => `${a.severity} ${a.condition}`), `${id} +${t / MIN} min`).toEqual(['warning active']);
        expect(alerts[0].prediction).toBeDefined();
      }
    }
  });
});

/**
 * Early warnings against the ten fault scenarios (docs/MONITORING_SCENARIOS.md §4).
 *
 * Scenario runs are built with a RECENT onset (not the simulator's backdate),
 * so at evaluation time the limit has not been crossed and — for the slow
 * faults — no alert has fired yet. Nothing about the scenarios is changed.
 */
import { describe, expect, it } from 'vitest';
import { createTelemetrySampler } from '@/data/telemetry';
import { sensorLimits } from '@/components/monitoring/sensorLimits';
import { getScenario, SCENARIOS } from '@/lib/monitoring/scenarios';
import { buildSeries } from '@/lib/monitoring/series';
import type { ScenarioId, SimulationState } from '@/lib/monitoring/types';
import { predictBuilding, type Prediction } from '@/lib/predict';
import { DAY0, HOUR, MIN, TIMES_OF_DAY, evaluate, findSensor, floorOnly, westlake } from './helpers';

interface Step {
  minutes: number;
  predictions: Prediction[];
}

/**
 * Walk a scenario forward in 5-minute steps from its onset until its alert
 * fires (or `maxMinutes`): the early warnings at every step before the alert.
 */
function walk(id: ScenarioId, onset: number, maxMinutes: number, building = floorOnly(westlake, getScenario(id).sensorId)) {
  const simulation: SimulationState = { [id]: { startedAt: onset } };
  const steps: Step[] = [];
  let alertAt: number | null = null;
  for (let minutes = 5; minutes <= maxMinutes; minutes += 5) {
    const now = onset + minutes * MIN;
    const alerts = evaluate(building, now, simulation);
    if (alerts.length > 0) {
      alertAt = minutes;
      break;
    }
    steps.push({ minutes, predictions: predictBuilding(building, buildSeries(building, now, simulation)).predictions });
  }
  return { steps, alertAt, first: steps.find((s) => s.predictions.length > 0) ?? null };
}

/** When the faulty reading really reaches its high limit (minute resolution). */
function trueCrossing(id: ScenarioId, onset: number): number {
  const { sensor } = findSensor(westlake, getScenario(id).sensorId);
  const limit = sensorLimits(sensor).find((l) => l.direction === 'above')!.value;
  const sample = createTelemetrySampler(sensor.id, sensor.type, sensor, { [id]: { startedAt: onset } });
  for (let t = onset; t < onset + 48 * HOUR; t += MIN) {
    const v = sample(t);
    if (v !== null && v >= limit) return t;
  }
  throw new Error('limit never reached');
}

describe('chiller-degradation — a slow drift (0.35 °F/h) is predicted hours before its alert', () => {
  const id = 'chiller-degradation';
  const sensorId = getScenario(id).sensorId;

  it.each(TIMES_OF_DAY)('onset %s: early warning ≥ 90 min before the alert, time-to-limit within ± 45 min of the true crossing', (_label, offset) => {
    const onset = DAY0 + offset;
    const crossing = trueCrossing(id, onset);
    const { steps, alertAt, first } = walk(id, onset, 6 * 60);

    // The alert engine's own predictive warning comes 2.9 – 4.2 h after onset (spec: within 6 h).
    expect(alertAt).not.toBeNull();
    // The early warning comes about an hour after onset — at least 90 minutes ahead of the alert.
    expect(first).not.toBeNull();
    expect(first!.minutes).toBeLessThanOrEqual(65);
    expect(alertAt! - first!.minutes).toBeGreaterThanOrEqual(90);

    // From its first appearance until the alert takes over it never drops out, and it is always the same story.
    const from = steps.indexOf(first!);
    for (const step of steps.slice(from)) {
      expect(step.predictions.map((p) => p.sensorId)).toEqual([sensorId]);
      const p = step.predictions[0];
      const now = onset + step.minutes * MIN;
      expect(p.kind).toBe('drifting-up');
      expect(p.origin).toBe('test');
      expect(p.expectedBasis).toBe('profile');
      expect(p.limit).toEqual({ value: 48, direction: 'above', label: 'High limit 48 °F' });
      expect(p.actual).toBeLessThan(48);
      expect(p.slopePerHour).toBeGreaterThan(0.3);
      expect(p.slopePerHour).toBeLessThan(0.4);
      // Tolerance: ± 45 min on a crossing that is 7 – 11 h away (measured worst case: 23 min).
      const trueEta = (crossing - now) / HOUR;
      expect(Math.abs(p.etaHours! - trueEta)).toBeLessThanOrEqual(0.75);
      // … and the truth lies inside the stated range.
      expect(p.etaRangeHours![0]).toBeLessThanOrEqual(trueEta);
      expect(p.etaRangeHours![1]!).toBeGreaterThanOrEqual(trueEta);
      expect(Math.abs(Date.parse(p.breachAt!) - crossing)).toBeLessThanOrEqual(45 * MIN);
      // The onset is found to within 15 minutes.
      expect(Math.abs(Date.parse(p.startedAt) - onset)).toBeLessThanOrEqual(15 * MIN);
      expect(p.summary).toMatch(/^Chilled Water Supply is drifting up 0\.3\d °F\/h — expected 4\d(\.\d)? °F, reading 4\d(\.\d)? °F — reaches its 48 °F limit in about /);
    }
    // Confidence grows with the evidence: never low for a steady drift, high from 1 h 45 min on.
    expect(steps.slice(from).every((s) => s.predictions[0].confidence !== 'low')).toBe(true);
    expect(steps.filter((s) => s.minutes >= 105).every((s) => s.predictions[0].confidence === 'high')).toBe(true);
  });

  it('whole building: the chilled water point is the only early warning', () => {
    const onset = DAY0 + 14 * HOUR;
    const now = onset + 2 * HOUR + 3 * MIN;
    const simulation: SimulationState = { [id]: { startedAt: onset } };
    expect(evaluate(westlake, now, simulation)).toEqual([]);
    const { predictions } = predictBuilding(westlake, buildSeries(westlake, now, simulation));
    expect(predictions.map((p) => p.sensorId)).toEqual([sensorId]);
    expect(predictions[0].structureId).toBe('aria');
    expect(predictions[0].floorName).toMatch(/Central Plant/);
  });

  it('once the fault is repaired the warning goes away', () => {
    const onset = DAY0 + 9 * HOUR;
    const b = floorOnly(westlake, sensorId);
    const repaired: SimulationState = { [id]: { startedAt: onset, endedAt: onset + 2 * HOUR } };
    expect(predictBuilding(b, buildSeries(b, onset + 2 * HOUR - MIN, { [id]: { startedAt: onset } })).predictions).toHaveLength(1);
    expect(predictBuilding(b, buildSeries(b, onset + 2 * HOUR + 5 * MIN, repaired)).predictions).toEqual([]);
  });
});

describe('water-leak — a sustained offset shows as "off-expected" before the 60-minute rule fires', () => {
  const id = 'water-leak';
  it.each(TIMES_OF_DAY)('onset %s: warning from about 30 min, ≥ 15 min before the alert, never called a drift', (_label, offset) => {
    const { steps, alertAt, first } = walk(id, DAY0 + offset, 120);
    expect(alertAt).not.toBeNull();
    expect(first).not.toBeNull();
    expect(first!.minutes).toBeLessThanOrEqual(35);
    expect(alertAt! - first!.minutes).toBeGreaterThanOrEqual(15);
    for (const step of steps.slice(steps.indexOf(first!))) {
      expect(step.predictions).toHaveLength(1);
      const p = step.predictions[0];
      expect(p.sensorId).toBe(getScenario(id).sensorId);
      expect(p.kind).toBe('off-expected');
      expect(p.residual).toBeGreaterThan(5);
      expect(p.residual).toBeLessThan(7);
      // No trend → no time is promised.
      expect(p.etaHours).toBeUndefined();
      expect(p.breachAt).toBeUndefined();
      expect(p.summary).toMatch(/is reading \d(\.\d)? GPM above expected .* holding steady/);
    }
  });
});

describe('fast ramps — the alert engine is at least as quick, and nothing wrong is predicted', () => {
  // The freezer warms 15 °F/h: the engine's own predictive warning fires 10–15 min after onset.
  // The ballroom jumps and climbs 18 °F/h: it is past its limit after 14 min (the alert follows at 40–45 min).
  // Neither leaves time for a trend to be established first; what matters is that nothing misleading is said.
  it.each(['refrigeration-loss', 'hvac-zone-overheat'] as const)('%s: any early warning is about the right point and the right time', (id) => {
    for (let k = 0; k < 24; k++) {
      const onset = DAY0 + k * HOUR + (k % 4) * 3 * MIN;
      const crossing = trueCrossing(id, onset);
      const { steps } = walk(id, onset, 60);
      for (const step of steps) {
        for (const p of step.predictions) {
          expect(p.sensorId).toBe(getScenario(id).sensorId);
          expect(p.kind).toBe('drifting-up');
          expect(Math.abs(Date.parse(p.breachAt!) - crossing)).toBeLessThanOrEqual(10 * MIN);
        }
      }
    }
  });
});

describe('step faults are not predictable — and nothing is predicted', () => {
  const STEPS: ScenarioId[] = ['power-loss', 'sensor-offline', 'fire-alarm', 'gas-leak', 'electrical-overload', 'elevator-entrapment'];

  it.each(STEPS)('%s: no early warning at any moment from onset until its alert', (id) => {
    for (const [, offset] of TIMES_OF_DAY) {
      const { steps, alertAt } = walk(id, DAY0 + offset, 90);
      expect(alertAt).not.toBeNull();
      expect(steps.flatMap((s) => s.predictions)).toEqual([]);
    }
  });

  it('nor in the minutes just before a step fault begins (a step gives no notice)', () => {
    for (const id of STEPS) {
      const onset = DAY0 + 10 * HOUR;
      const b = floorOnly(westlake, getScenario(id).sensorId);
      for (const before of [1, 6, 30]) {
        expect(predictBuilding(b, buildSeries(b, onset - before * MIN, { [id]: { startedAt: onset } })).predictions).toEqual([]);
      }
    }
  });

  it('a point whose fault has put it past its limit is never listed, alert or not', () => {
    // Panel overload: 91 % of rating against an 80 % limit — the alert needs 30 min; no warning in between.
    const id = 'electrical-overload';
    const onset = DAY0 + 14 * HOUR;
    const b = floorOnly(westlake, getScenario(id).sensorId);
    const now = onset + 15 * MIN;
    expect(evaluate(b, now, { [id]: { startedAt: onset } })).toEqual([]);
    expect(predictBuilding(b, buildSeries(b, now, { [id]: { startedAt: onset } })).predictions).toEqual([]);
  });
});

describe('all ten scenarios at their normal backdate — every one already has its alert, so no early warning remains', () => {
  it('backdated runs: alerts only', () => {
    const now = DAY0 + 14 * HOUR;
    for (const scenario of SCENARIOS) {
      const simulation: SimulationState = { [scenario.id]: { startedAt: now - scenario.backdateMinutes * MIN } };
      const b = floorOnly(westlake, scenario.sensorId);
      const alerts = evaluate(b, now, simulation);
      expect(alerts.map((a) => a.sensorId)).toEqual([scenario.sensorId]);
      const { predictions } = predictBuilding(b, buildSeries(b, now, simulation), { exclude: new Set(alerts.map((a) => a.sensorId)) });
      expect(predictions).toEqual([]);
    }
  });
});

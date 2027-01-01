/**
 * Spec §4: the ten synthetic fault scenarios.
 * Fixed clock; every expectation is tried at several times of day so nothing
 * depends on the wall clock.
 */
import { describe, expect, it } from 'vitest';
import { generateTelemetry } from '@/data/telemetry';
import { SCENARIOS, getScenario, startScenario, stopScenario } from '@/lib/monitoring/scenarios';
import type { Alert, FaultBehaviour, SimulationState } from '@/lib/monitoring/types';
import { DAY0, evaluate, findSensor, floorOnly, HOUR, MIN, TIMES_OF_DAY, westlake } from './helpers';

// Also an off-grid wall clock, as the real server sees.
const STARTS: Array<[string, number]> = [...TIMES_OF_DAY, ['11:07:43', 11 * HOUR + 7 * MIN + 43_000]];

/** Detection latency table of §4 (minutes from fault onset). */
const LATENCY: Record<FaultBehaviour, number> = {
  'fire-alarm': 5,
  'power-loss': 15,
  'sensor-offline': 20,
  'gas-leak': 15,
  'refrigeration-loss': 30,
  'elevator-entrapment': 35,
  'electrical-overload': 35,
  'hvac-zone-overheat': 50,
  'water-leak': 65,
  'chiller-degradation': 360,
};

function open(alerts: Alert[]): Alert[] {
  return alerts.filter((a) => a.workflow !== 'resolved');
}

/** When the injected chilled-water temperature really crosses the alarm limit. */
function trueChillerCrossing(sim: SimulationState): number {
  const def = getScenario('chiller-degradation');
  const { sensor } = findSensor(westlake, def.sensorId);
  const onset = sim['chiller-degradation']!.startedAt;
  const points = generateTelemetry(
    sensor.id, sensor.type, new Date(onset).toISOString(), new Date(onset + 40 * HOUR).toISOString(), 5, sensor, sim,
  );
  const crossing = points.find((p) => p.value > sensor.alarm!.high!);
  if (!crossing) throw new Error('chilled water never crosses its limit');
  return new Date(crossing.timestamp).getTime();
}

describe('scenario definitions match the spec table', () => {
  it('has the ten scenarios on 2200 Westlake sensors that exist', () => {
    expect(SCENARIOS).toHaveLength(10);
    for (const s of SCENARIOS) {
      expect(s.buildingId).toBe('2200-westlake');
      expect(() => findSensor(westlake, s.sensorId)).not.toThrow();
    }
  });
});

for (const [label, offset] of STARTS) {
  describe(`scenarios started at ${label} UTC`, () => {
    const now = DAY0 + offset;

    it('starts from zero open alerts', () => {
      expect(open(evaluate(westlake, now))).toEqual([]);
    });

    for (const scenario of SCENARIOS) {
      describe(scenario.id, () => {
        const sim = startScenario({}, scenario.id, now);

        it('right after start: exactly one open alert — the expected one on the expected sensor', () => {
          const alerts = open(evaluate(westlake, now, sim));
          expect(alerts.map((a) => `${a.faultType} ${a.severity} ${a.sensorId}`)).toEqual([
            `${scenario.faultType} ${scenario.expectedSeverity} ${scenario.sensorId}`,
          ]);
          const [alert] = alerts;
          expect(alert.condition).toBe('active');
          expect(alert.clearedAt).toBeUndefined();
          expect(alert.buildingId).toBe('2200-westlake');
          expect(alert.id).toBe(`${alert.faultType}:${alert.sensorId}:${alert.startedAt}`);
          // The episode began at the (backdated) onset, never before it, and was detected by now.
          const onset = sim[scenario.id]!.startedAt;
          expect(new Date(alert.startedAt).getTime()).toBeGreaterThanOrEqual(onset - 5 * MIN);
          expect(new Date(alert.detectedAt).getTime()).toBeGreaterThanOrEqual(new Date(alert.startedAt).getTime());
          expect(new Date(alert.detectedAt).getTime()).toBeLessThanOrEqual(now);
          // Contract: what the operator needs is filled in.
          expect(alert.title.length).toBeGreaterThan(5);
          expect(alert.summary.length).toBeGreaterThan(20);
          expect(alert.evidence.length).toBeGreaterThanOrEqual(1);
          expect(alert.evidence.join(' ')).toMatch(/\d/);
          expect(alert.impact.length).toBeGreaterThan(20);
          expect(alert.runbook.length).toBeGreaterThanOrEqual(3);
          expect(new Set(alert.runbook.map((s) => s.id)).size).toBe(alert.runbook.length);
          const { sensor, floor } = findSensor(westlake, scenario.sensorId);
          expect(alert.sensorName).toBe(sensor.name);
          expect(alert.floorId).toBe(floor.id);
          expect(alert.floorName).toBe(floor.name);
          expect(alert.structureId).toBe(floor.structureId);
          expect(alert.structureName).toBe(westlake.structures!.find((s) => s.id === floor.structureId)!.name);
          expect(alert.relatedSensorIds).not.toContain(alert.sensorId);
          const allSensors = new Set(westlake.floors.flatMap((f) => f.sensors.map((s) => s.id)));
          for (const id of alert.relatedSensorIds) expect(allSensors.has(id)).toBe(true);
          const allNodes = new Set(westlake.systems.flatMap((s) => s.nodes.map((n) => n.id)));
          for (const id of alert.relatedNodeIds) expect(allNodes.has(id)).toBe(true);
          if (scenario.id === 'sensor-offline') expect(alert.currentValue).toBeNull();
          else expect(typeof alert.currentValue).toBe('number');
        });

        it(`is detected within ${LATENCY[scenario.behaviour]} min of the fault onset`, () => {
          // Clock advances from the onset in 5-minute steps; the fault began exactly at `now`.
          const small = floorOnly(westlake, scenario.sensorId);
          const run: SimulationState = { [scenario.id]: { startedAt: now } };
          let detectedAfter: number | null = null;
          let first: Alert | undefined;
          for (let minutes = 0; minutes <= LATENCY[scenario.behaviour]; minutes += 5) {
            const alerts = evaluate(small, now + minutes * MIN, run);
            expect(alerts.length).toBeLessThanOrEqual(1);
            if (alerts.length === 1) {
              detectedAfter = minutes;
              first = alerts[0];
              break;
            }
          }
          expect(detectedAfter, 'never detected inside the bound').not.toBeNull();
          expect(first!.faultType).toBe(scenario.faultType);
          expect(first!.sensorId).toBe(scenario.sensorId);

          const at = (minutes: number) => {
            const alerts = evaluate(small, now + minutes * MIN, run);
            expect(alerts).toHaveLength(1);
            return alerts[0];
          };
          const bound = LATENCY[scenario.behaviour];
          switch (scenario.id) {
            case 'fire-alarm':
            case 'power-loss':
            case 'gas-leak':
            case 'elevator-entrapment':
              expect(first!.severity).toBe('critical');
              expect(at(bound).severity).toBe('critical');
              break;
            case 'electrical-overload':
            case 'water-leak':
              expect(first!.severity).toBe('warning');
              expect(at(bound).severity).toBe('warning');
              break;
            case 'sensor-offline':
              expect(first!.severity).toBe('warning');
              expect(at(bound).severity).toBe('warning');
              expect(at(50).severity).toBe('warning');
              expect(at(60).severity).toBe('critical'); // FIRE sensor, ≥ 60 min
              expect(at(60).id).toBe(first!.id);
              break;
            case 'refrigeration-loss': {
              expect(first!.severity).toBe('warning');
              expect(first!.prediction).toBeDefined();
              const detectedAt = now + detectedAfter! * MIN;
              const breach = new Date(first!.prediction!.breachAt).getTime();
              expect(breach).toBeGreaterThanOrEqual(detectedAt);
              expect(breach).toBeLessThanOrEqual(detectedAt + 2 * HOUR);
              const later = at(75);
              expect(later.severity).toBe('critical');
              expect(later.id).toBe(first!.id);
              break;
            }
            case 'hvac-zone-overheat': {
              expect(first!.severity).toBe('warning');
              const later = at(75);
              expect(later.severity).toBe('critical');
              expect(later.id).toBe(first!.id);
              break;
            }
            case 'chiller-degradation': {
              const crossing = trueChillerCrossing(run);
              for (const alert of [first!, at(bound)]) {
                expect(alert.severity).toBe('warning');
                expect(alert.prediction).toBeDefined();
                expect(alert.prediction!.threshold).toBe(48);
                const breach = new Date(alert.prediction!.breachAt).getTime();
                expect(Math.abs(breach - crossing) / HOUR).toBeLessThanOrEqual(2);
              }
              break;
            }
          }
        });

        it('recovers: within 10 min of the repair the condition is cleared, clearedAt is set, the alert stays open', () => {
          const before = open(evaluate(westlake, now, sim));
          expect(before).toHaveLength(1);
          // Repaired 12 minutes after the scenario was started (off the 5-minute grid on purpose).
          const repairedAt = now + 12 * MIN;
          const stopped = stopScenario(sim, scenario.id, repairedAt);
          expect(stopped[scenario.id]!.endedAt).toBe(repairedAt);
          const after = evaluate(westlake, repairedAt + 10 * MIN, stopped);
          expect(after).toHaveLength(1);
          const [alert] = after;
          expect(alert.id).toBe(before[0].id);
          expect(alert.condition).toBe('cleared');
          expect(alert.clearedAt).toBeDefined();
          const clearedAt = new Date(alert.clearedAt!).getTime();
          expect(clearedAt).toBeGreaterThanOrEqual(repairedAt);
          expect(clearedAt).toBeLessThanOrEqual(repairedAt + 10 * MIN);
          expect(alert.workflow).not.toBe('resolved'); // open until an operator resolves it
          expect(typeof alert.currentValue).toBe('number');
          // …and it is still there, still cleared, hours later.
          const later = evaluate(westlake, repairedAt + 6 * HOUR, stopped);
          expect(later.map((a) => `${a.id} ${a.condition}`)).toEqual([`${alert.id} cleared`]);
          expect(later[0].clearedAt).toBe(alert.clearedAt);
        });

        it('keeps the same alert id while the clock advances', () => {
          const small = floorOnly(westlake, scenario.sensorId);
          const id0 = evaluate(small, now, sim).map((a) => a.id);
          expect(id0).toHaveLength(1);
          for (const minutes of [1, 5, 10, 25, 60, 180, 420]) {
            const alerts = evaluate(small, now + minutes * MIN, sim);
            expect(alerts.map((a) => a.id), `+${minutes} min`).toEqual(id0);
            expect(alerts[0].startedAt).toBe(evaluate(small, now, sim)[0].startedAt);
          }
        });
      });
    }

    it('chiller-degradation: prediction breach time is within ± 2 h of the true crossing', () => {
      const sim = startScenario({}, 'chiller-degradation', now);
      const [alert] = evaluate(westlake, now, sim);
      expect(alert.prediction).toBeDefined();
      expect(alert.threshold?.value).toBe(48);
      const breach = new Date(alert.prediction!.breachAt).getTime();
      expect(breach).toBeGreaterThan(now);
      expect(Math.abs(breach - trueChillerCrossing(sim)) / HOUR).toBeLessThanOrEqual(2);
    });

    it('refrigeration-loss: a predicted warning early, critical later — the same alert', () => {
      const small = floorOnly(westlake, 'w22-wfm-f1-hvac-9');
      const run: SimulationState = { 'refrigeration-loss': { startedAt: now } };
      const [early] = evaluate(small, now + 30 * MIN, run);
      expect(early.faultType).toBe('refrigeration-loss');
      expect(early.severity).toBe('warning');
      expect(early.prediction).toBeDefined();
      expect(early.prediction!.threshold).toBe(5);
      const [late] = evaluate(small, now + 80 * MIN, run);
      expect(late.severity).toBe('critical');
      expect(late.id).toBe(early.id);
      expect(late.startedAt).toBe(early.startedAt);
      expect(late.detectedAt).toBe(early.detectedAt);
    });

    it('sensor offline raises only sensor-offline; a FIRE sensor offline ≥ 60 min is critical', () => {
      const run: SimulationState = { 'sensor-offline': { startedAt: now } };
      for (const minutes of [20, 45, 60, 90, 300]) {
        const alerts = evaluate(westlake, now + minutes * MIN, run);
        expect(alerts.map((a) => a.faultType), `+${minutes} min`).toEqual(['sensor-offline']);
        expect(alerts[0].severity).toBe(minutes >= 60 ? 'critical' : 'warning');
        expect(alerts[0].currentValue).toBeNull();
      }
    });

    it('all ten scenarios at once give ten alerts, one per scenario', () => {
      let sim: SimulationState = {};
      for (const s of SCENARIOS) sim = startScenario(sim, s.id, now);
      const alerts = evaluate(westlake, now, sim);
      expect(alerts.map((a) => `${a.faultType} ${a.severity} ${a.sensorId}`).sort()).toEqual(
        SCENARIOS.map((s) => `${s.faultType} ${s.expectedSeverity} ${s.sensorId}`).sort(),
      );
    });
  });
}

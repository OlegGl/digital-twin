/**
 * Fault scenarios at the second location. Newmark Tower's nine scenarios are
 * the spec's fault behaviours (docs/MONITORING_SCENARIOS.md §4) on its own
 * points, and are held to the same criteria as the ten of 2200 Westlake:
 * exactly one alert — the expected one — detected inside the same bound, and
 * cleared after the repair. And a fault at one location never shows at the other.
 */
import { describe, expect, it } from 'vitest';
import {
  ALL_SCENARIOS, NEWMARK_SCENARIOS, SCENARIOS, SCENARIO_BUILDING_IDS, getScenario, parseSimulation, runningAt, scenariosFor,
  serializeSimulation, simulationAt, startScenario, stopScenario,
} from '@/lib/monitoring/scenarios';
import { FAULT_BEHAVIOURS, type Alert, type FaultBehaviour, type SimulationState } from '@/lib/monitoring/types';
import { DAY0, evaluate, findSensor, floorOnly, HOUR, MIN, TIMES_OF_DAY, newmark, westlake } from './helpers';

const STARTS: Array<[string, number]> = [...TIMES_OF_DAY, ['11:07:43', 11 * HOUR + 7 * MIN + 43_000]];

/** Detection latency table of §4 (minutes from fault onset) — per behaviour, the same at every location. */
const LATENCY: Record<FaultBehaviour, number> = {
  'fire-alarm': 5, 'power-loss': 15, 'sensor-offline': 20, 'gas-leak': 15, 'refrigeration-loss': 30,
  'elevator-entrapment': 35, 'electrical-overload': 35, 'hvac-zone-overheat': 50, 'water-leak': 65, 'chiller-degradation': 360,
};

const open = (alerts: Alert[]) => alerts.filter((a) => a.workflow !== 'resolved');

describe('scenario definitions', () => {
  it('the ten of the spec are untouched and named after their behaviour', () => {
    expect(SCENARIOS.map((s) => s.id)).toEqual([...FAULT_BEHAVIOURS]);
    for (const s of SCENARIOS) {
      expect(s.behaviour).toBe(s.id);
      expect(s.buildingId).toBe('2200-westlake');
    }
  });

  it('Newmark Tower has nine: every behaviour but the chiller, each on a point of its own that exists', () => {
    expect(NEWMARK_SCENARIOS).toHaveLength(9);
    expect(NEWMARK_SCENARIOS.map((s) => s.behaviour).sort()).toEqual(FAULT_BEHAVIOURS.filter((b) => b !== 'chiller-degradation').sort());
    for (const s of NEWMARK_SCENARIOS) {
      expect(s.buildingId).toBe('newmark-tower');
      expect(() => findSensor(newmark, s.sensorId)).not.toThrow();
      const twin = SCENARIOS.find((x) => x.behaviour === s.behaviour)!;
      expect([s.faultType, s.expectedSeverity, s.backdateMinutes]).toEqual([twin.faultType, twin.expectedSeverity, twin.backdateMinutes]);
    }
  });

  it('ids and points are unique across all buildings', () => {
    expect(new Set(ALL_SCENARIOS.map((s) => s.id)).size).toBe(19);
    expect(new Set(ALL_SCENARIOS.map((s) => s.sensorId)).size).toBe(19);
    expect(SCENARIO_BUILDING_IDS).toEqual(['2200-westlake', 'newmark-tower']);
  });

  it('are listed per building', () => {
    expect(scenariosFor('2200-westlake')).toEqual(SCENARIOS);
    expect(scenariosFor('newmark-tower')).toEqual(NEWMARK_SCENARIOS);
    expect(scenariosFor('some-other-building')).toEqual([]);
    expect(scenariosFor(null)).toEqual([]);
    expect(getScenario('nmk-gas-leak').sensorId).toBe('nmk-rtl-f4-gas-1');
  });

  it('survive the simulator cookie', () => {
    const sim = startScenario(startScenario({}, 'nmk-freezer-warming', DAY0), 'gas-leak', DAY0);
    expect(parseSimulation(serializeSimulation(sim))).toEqual(sim);
  });
});

for (const [label, offset] of STARTS) {
  describe(`Newmark Tower scenarios started at ${label} UTC`, () => {
    const now = DAY0 + offset;

    it('starts from zero open alerts', () => {
      expect(open(evaluate(newmark, now))).toEqual([]);
    });

    for (const scenario of NEWMARK_SCENARIOS) {
      describe(scenario.id, () => {
        const sim = startScenario({}, scenario.id, now);

        it('right after start: exactly one open alert — the expected one on the expected sensor', () => {
          const alerts = open(evaluate(newmark, now, sim));
          expect(alerts.map((a) => `${a.faultType} ${a.severity} ${a.sensorId}`)).toEqual([
            `${scenario.faultType} ${scenario.expectedSeverity} ${scenario.sensorId}`,
          ]);
          const [alert] = alerts;
          expect(alert.condition).toBe('active');
          expect(alert.buildingId).toBe('newmark-tower');
          expect(alert.id).toBe(`${alert.faultType}:${alert.sensorId}:${alert.startedAt}`);
          const { sensor, floor } = findSensor(newmark, scenario.sensorId);
          expect(alert.sensorName).toBe(sensor.name);
          expect(alert.floorName).toBe(floor.name);
          expect(alert.structureName).toBe(newmark.structures!.find((s) => s.id === floor.structureId)!.name);
          expect(alert.summary.length).toBeGreaterThan(20);
          expect(alert.impact.length).toBeGreaterThan(20);
          expect(alert.runbook.length).toBeGreaterThanOrEqual(3);
          // Everything it points at is in this building, never in the other.
          const mySensors = new Set(newmark.floors.flatMap((f) => f.sensors.map((s) => s.id)));
          for (const id of alert.relatedSensorIds) expect(mySensors.has(id), id).toBe(true);
          const myNodes = new Set(newmark.systems.flatMap((s) => s.nodes.map((n) => n.id)));
          for (const id of alert.relatedNodeIds) expect(myNodes.has(id), id).toBe(true);
          // The words are about this building: nothing of 2200 Westlake leaks into them.
          const words = [alert.title, alert.summary, alert.impact, ...alert.evidence, ...alert.runbook.map((s) => s.text)].join(' ');
          expect(words).not.toMatch(/\b(Whole Foods|Westlake|Aria|Arte|Azur|La Loba|1 Hotel|Rainier Ballroom)\b/);
        });

        it(`is detected within ${LATENCY[scenario.behaviour]} min of the fault onset`, () => {
          const small = floorOnly(newmark, scenario.sensorId);
          const run: SimulationState = { [scenario.id]: { startedAt: now } };
          let detectedAfter: number | null = null;
          for (let minutes = 0; minutes <= LATENCY[scenario.behaviour]; minutes += 5) {
            const alerts = evaluate(small, now + minutes * MIN, run);
            expect(alerts.length).toBeLessThanOrEqual(1);
            if (alerts.length === 1) {
              expect(alerts[0].faultType).toBe(scenario.faultType);
              expect(alerts[0].sensorId).toBe(scenario.sensorId);
              detectedAfter = minutes;
              break;
            }
          }
          expect(detectedAfter, 'never detected inside the bound').not.toBeNull();
        });

        it('clears within 10 minutes of the repair and raises nothing else', () => {
          const repaired = stopScenario(sim, scenario.id, now + 5 * MIN);
          const alerts = evaluate(newmark, now + 15 * MIN, repaired);
          expect(alerts.map((a) => a.sensorId)).toEqual([scenario.sensorId]);
          expect(alerts[0].condition).toBe('cleared');
        });

        it('is not seen at 2200 Westlake', () => {
          expect(evaluate(westlake, now, sim)).toEqual([]);
        });
      });
    }
  });
}

describe('two locations at once', () => {
  const now = DAY0 + 14 * HOUR;
  let sim: SimulationState = {};
  for (const id of ['gas-leak', 'power-loss', 'nmk-freezer-warming', 'nmk-sprinkler-flow', 'nmk-water-leak'] as const) sim = startScenario(sim, id, now);

  it('each building reports its own faults and only those', () => {
    expect(evaluate(westlake, now, sim).map((a) => a.sensorId).sort()).toEqual([getScenario('gas-leak').sensorId, getScenario('power-loss').sensorId].sort());
    expect(evaluate(newmark, now, sim).map((a) => a.sensorId).sort()).toEqual(
      [getScenario('nmk-freezer-warming').sensorId, getScenario('nmk-sprinkler-flow').sensorId, getScenario('nmk-water-leak').sensorId].sort(),
    );
  });

  it('every Westlake scenario still raises exactly its alert while Newmark has faults of its own', () => {
    for (const scenario of SCENARIOS) {
      const both = startScenario(startScenario({}, 'nmk-gas-leak', now), scenario.id, now);
      expect(open(evaluate(westlake, now, both)).map((a) => a.sensorId), scenario.id).toEqual([scenario.sensorId]);
    }
  });

  it('the simulation splits by building', () => {
    expect(Object.keys(simulationAt(sim, '2200-westlake')).sort()).toEqual(['gas-leak', 'power-loss']);
    expect(Object.keys(simulationAt(sim, 'newmark-tower')).sort()).toEqual(['nmk-freezer-warming', 'nmk-sprinkler-flow', 'nmk-water-leak']);
    expect(runningAt(sim, '2200-westlake')).toBe(2);
    expect(runningAt(stopScenario(sim, 'gas-leak', now + MIN), '2200-westlake')).toBe(1);
    expect(runningAt(sim, 'newmark-tower')).toBe(3);
    expect(runningAt(sim, 'elsewhere')).toBe(0);
  });
});

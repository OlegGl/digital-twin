/**
 * Spec §4/§5: the simulation overlay as seen through `generateTelemetry`
 * (what /api/telemetry serves) and backwards compatibility of its signature.
 */
import { describe, expect, it } from 'vitest';
import { generateTelemetry } from '@/data/telemetry';
import { getScenario, parseSimulation, serializeSimulation, startScenario, stopScenario } from '@/lib/monitoring/scenarios';
import type { ScenarioId, SimulationState } from '@/lib/monitoring/types';
import { SensorType } from '@/types';
import { DAY0, findSensor, HOUR, MIN, westlake } from './helpers';

const NOW = DAY0 + 14 * HOUR;
const isoAt = (ms: number) => new Date(ms).toISOString();

function telemetry(id: ScenarioId, sim: SimulationState | undefined, from: number, to: number) {
  const { sensor } = findSensor(westlake, getScenario(id).sensorId);
  return generateTelemetry(sensor.id, sensor.type, isoAt(from), isoAt(to), 5, sensor, sim);
}
const onset = (id: ScenarioId) => NOW - getScenario(id).backdateMinutes * MIN;

describe('generateTelemetry', () => {
  it('still works with the original five arguments', () => {
    for (const type of Object.values(SensorType)) {
      const points = generateTelemetry('some-sensor', type, isoAt(NOW - HOUR), isoAt(NOW), 15);
      expect(points).toHaveLength(5);
      expect(points[0].timestamp).toBe(isoAt(NOW - HOUR));
      for (const p of points) expect(Number.isFinite(p.value)).toBe(true);
      expect(generateTelemetry('some-sensor', type, isoAt(NOW - HOUR), isoAt(NOW), 15)).toEqual(points);
    }
  });

  it('a simulation for another sensor changes nothing', () => {
    const sim = startScenario({}, 'fire-alarm', NOW);
    expect(telemetry('gas-leak', sim, NOW - 3 * HOUR, NOW)).toEqual(telemetry('gas-leak', undefined, NOW - 3 * HOUR, NOW));
  });

  it('values before the fault onset are untouched; normal again from endedAt', () => {
    for (const id of ['hvac-zone-overheat', 'water-leak', 'electrical-overload', 'gas-leak', 'chiller-degradation'] as ScenarioId[]) {
      const sim = stopScenario(startScenario({}, id, NOW), id, NOW + 20 * MIN);
      const healthy = telemetry(id, undefined, onset(id) - HOUR, NOW + 2 * HOUR);
      const faulty = telemetry(id, sim, onset(id) - HOUR, NOW + 2 * HOUR);
      expect(faulty).toHaveLength(healthy.length);
      faulty.forEach((p, i) => {
        const ts = new Date(p.timestamp).getTime();
        const inside = ts >= onset(id) && ts < NOW + 20 * MIN;
        // (a drift starts from the normal value, so the very first sample may still equal it)
        if (inside && ts === onset(id)) return;
        if (inside) expect(p.value, `${id} ${p.timestamp}`).not.toBe(healthy[i].value);
        else expect(p.value, `${id} ${p.timestamp}`).toBe(healthy[i].value);
      });
    }
  });
});

describe('injected behaviour (§4 table)', () => {
  it('hvac-zone-overheat: 76 °F + 3 °F per 10 min, capped at 90 °F', () => {
    const points = telemetry('hvac-zone-overheat', startScenario({}, 'hvac-zone-overheat', NOW), onset('hvac-zone-overheat'), NOW);
    expect(points.slice(0, 5).map((p) => p.value)).toEqual([76, 77.5, 79, 80.5, 82]);
    expect(Math.max(...points.map((p) => p.value))).toBe(90);
    expect(points[points.length - 1].value).toBe(90);
  });

  it('refrigeration-loss: rises 15 °F per hour from its normal value, capped at 40 °F', () => {
    const start = onset('refrigeration-loss');
    const sim = { 'refrigeration-loss': { startedAt: start } };
    const points = telemetry('refrigeration-loss', sim, start, start + 4 * HOUR);
    expect(Math.abs(points[0].value + 5)).toBeLessThanOrEqual(0.84);
    for (let i = 1; i <= 24; i++) expect(points[i].value - points[i - 1].value).toBeCloseTo(1.25, 2);
    expect(points[12].value - points[0].value).toBeCloseTo(15, 1);
    expect(points[points.length - 1].value).toBe(40);
    expect(Math.max(...points.map((p) => p.value))).toBe(40);
  });

  it('chiller-degradation: drifts up 0.35 °F per hour', () => {
    const start = onset('chiller-degradation');
    const sim = { 'chiller-degradation': { startedAt: start } };
    const healthy = telemetry('chiller-degradation', undefined, start, start + 10 * HOUR);
    const faulty = telemetry('chiller-degradation', sim, start, start + 10 * HOUR);
    faulty.forEach((p, i) => expect(p.value - healthy[i].value).toBeCloseTo((0.35 * i) / 12, 1));
    expect(faulty[120].value - healthy[120].value).toBeCloseTo(3.5, 1);
  });

  it('water-leak: continuous extra 6 GPM; gas-leak: continuous extra 8 therms', () => {
    for (const [id, extra] of [['water-leak', 6], ['gas-leak', 8]] as Array<[ScenarioId, number]>) {
      const sim = startScenario({}, id, NOW);
      const healthy = telemetry(id, undefined, onset(id), NOW);
      telemetry(id, sim, onset(id), NOW).forEach((p, i) => expect(p.value - healthy[i].value).toBeCloseTo(extra, 5));
    }
  });

  it('electrical-overload: held at 91 % of rating ± 1 %', () => {
    const { sensor } = findSensor(westlake, getScenario('electrical-overload').sensorId);
    for (const p of telemetry('electrical-overload', startScenario({}, 'electrical-overload', NOW), onset('electrical-overload'), NOW + 6 * HOUR)) {
      expect(p.value / sensor.max).toBeGreaterThanOrEqual(0.9 - 1e-3);
      expect(p.value / sensor.max).toBeLessThanOrEqual(0.92 + 1e-3);
    }
  });

  it('power-loss: 0 kW; fire-alarm: 1; elevator-entrapment: frozen at 42 %', () => {
    for (const [id, value] of [['power-loss', 0], ['fire-alarm', 1], ['elevator-entrapment', 42]] as Array<[ScenarioId, number]>) {
      const points = telemetry(id, startScenario({}, id, NOW), onset(id), NOW + HOUR);
      expect(points.length).toBeGreaterThan(12);
      expect(new Set(points.map((p) => p.value))).toEqual(new Set([value]));
    }
  });

  it('sensor-offline: no points at all in the interval', () => {
    const start = onset('sensor-offline');
    const sim = stopScenario(startScenario({}, 'sensor-offline', NOW), 'sensor-offline', NOW + 10 * MIN);
    const points = telemetry('sensor-offline', sim, start - 30 * MIN, NOW + 30 * MIN);
    const times = points.map((p) => new Date(p.timestamp).getTime());
    expect(times.filter((t) => t >= start && t < NOW + 10 * MIN)).toEqual([]);
    expect(times.filter((t) => t < start)).toHaveLength(6);
    expect(times.filter((t) => t >= NOW + 10 * MIN)).toHaveLength(5);
  });
});

describe('simulation cookie', () => {
  it('round-trips through serialize / parse', () => {
    const sim = stopScenario(startScenario(startScenario({}, 'gas-leak', NOW), 'fire-alarm', NOW), 'fire-alarm', NOW + MIN);
    expect(parseSimulation(serializeSimulation(sim))).toEqual(sim);
    // Cookie parsers may hand the value over already URL-decoded.
    expect(parseSimulation(JSON.stringify(sim))).toEqual(sim);
    expect(parseSimulation('not json')).toEqual({});
  });
});

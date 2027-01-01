/**
 * Walk-through finding 3: a sensor that has stopped delivering samples must
 * not look fresh. Its freshness is the time of its LAST ACTUAL sample, late
 * and then STALE in step with the "sensor offline" alert — for the simulated
 * `sensor-offline` scenario (generated telemetry) and for a fed sensor alike.
 */
import { describe, expect, it } from 'vitest';
import { presentFreshness, sensorFreshnessInput, sensorFreshnessOf } from '@/lib/integrations/sensorFreshness';
import { detectAlerts } from '@/lib/monitoring/engine';
import { getScenario, startScenario, stopScenario } from '@/lib/monitoring/scenarios';
import { buildSeries, latestValues } from '@/lib/monitoring/series';
import type { SimulationState } from '@/lib/monitoring/types';
import { DAY0, HOUR, MIN, floorOnly, westlake } from './helpers';
import { bucketize, cadence, harness } from './service-harness';

const iso = (t: number) => new Date(t).toISOString();
const SCENARIO = getScenario('sensor-offline');
const SENSOR = SCENARIO.sensorId;
const small = floorOnly(westlake, SENSOR);
/** The fault begins exactly on the grid: the last delivered sample is the one 5 minutes before. */
const ONSET = DAY0 + 14 * HOUR;
const LAST_SAMPLE = ONSET - 5 * MIN;
const RUN: SimulationState = { 'sensor-offline': { startedAt: ONSET, runId: 'run-offline' } };

describe('a simulated offline sensor (generated telemetry)', () => {
  it('a healthy generated sensor still has no entry', () => {
    expect(sensorFreshnessOf(buildSeries(small, ONSET + 22 * MIN, {}), ONSET + 22 * MIN)).toEqual({});
  });

  it('reports its last actual sample, goes late, then STALE exactly when the offline alert is raised', () => {
    const states: string[] = [];
    for (const minutes of [1, 4, 6, 9, 10, 12, 20, 29, 90]) {
      const now = ONSET + minutes * MIN + 20_000;
      const series = buildSeries(small, now, RUN);
      const entry = sensorFreshnessOf(series, now)[SENSOR];
      expect(entry, `${minutes} min`).toEqual({ lastSampleAt: iso(LAST_SAMPLE), expectedCadenceSeconds: 300, staleAfterSeconds: 900, generated: true });
      const input = sensorFreshnessInput({ generatedAt: iso(now), sensorFreshness: { [SENSOR]: entry } }, SENSOR);
      expect(input.origin).toBe('generated'); // still test data: the violet flask, never the green plug
      const view = presentFreshness(input, now);
      const offlineAlert = detectAlerts(small, series).some((a) => a.faultType === 'sensor-offline' && a.sensorId === SENSOR && a.condition === 'active');
      states.push(`${minutes}:${view.status}`);
      // STALE ⇔ the "sensor offline" alert is up ⇔ the value card says "No data".
      expect(view.status === 'stale', `${minutes} min`).toBe(offlineAlert);
      expect(latestValues(series)[SENSOR] === null, `${minutes} min`).toBe(offlineAlert);
    }
    expect(states).toEqual(['1:fresh', '4:late', '6:late', '9:late', '10:stale', '12:stale', '20:stale', '29:stale', '90:stale']);
  });

  it('never claims a sample newer than the alert\'s "has not reported for N min"', () => {
    const now = ONSET + 29 * MIN + 20_000;
    const series = buildSeries(small, now, RUN);
    const alert = detectAlerts(small, series).find((a) => a.faultType === 'sensor-offline')!;
    const entry = sensorFreshnessOf(series, now)[SENSOR];
    // The alert counts from the first missed sample; the last delivered one is one 5-minute step earlier.
    expect(Date.parse(alert.startedAt) - Date.parse(entry.lastSampleAt!)).toBe(5 * MIN);
    expect(presentFreshness(sensorFreshnessInput({ generatedAt: iso(now), sensorFreshness: { [SENSOR]: entry } }, SENSOR), now).text).toBe('STALE — last update 34 min ago');
  });

  it('a sensor with no sample in the whole window is STALE with no time', () => {
    const now = ONSET + 10 * MIN;
    const series = buildSeries(small, now, { 'sensor-offline': { startedAt: now - 72 * HOUR } });
    const entry = sensorFreshnessOf(series, now)[SENSOR];
    expect(entry.lastSampleAt).toBeNull();
    expect(presentFreshness(sensorFreshnessInput({ generatedAt: iso(now), sensorFreshness: { [SENSOR]: entry } }, SENSOR), now).status).toBe('stale');
  });

  it('through the monitoring service: /api/alerts carries the entry while the fault is on, and drops it once repaired', async () => {
    const h = harness(westlake);
    const healthy = await h.alerts({}, ONSET - MIN);
    expect(healthy.sensorFreshness).toBeUndefined();

    // The simulator's own "Start fault": backdated so the alert is up at once.
    const started = ONSET + 2 * MIN;
    const sim = startScenario({}, 'sensor-offline', started);
    const now = started + 90_000;
    const response = await h.alerts(sim, now);
    const alert = response.alerts.find((a) => a.sensorId === SENSOR && a.faultType === 'sensor-offline');
    expect(alert?.condition).toBe('active');
    expect(response.latestValues?.[SENSOR]).toBeNull();
    const entry = response.sensorFreshness?.[SENSOR];
    expect(entry).toMatchObject({ expectedCadenceSeconds: 300, staleAfterSeconds: 900, generated: true });
    // Only the offline sensor gets an entry; it is not turned into a "real" sensor.
    expect(Object.keys(response.sensorFreshness ?? {})).toEqual([SENSOR]);
    expect(response.realSensorIds).not.toContain(SENSOR);

    const view = presentFreshness(sensorFreshnessInput(response, SENSOR), now);
    expect(view.status).toBe('stale');
    // Consistent with the alert: last sample = one grid step before the first missed sample the alert counts from.
    const onset = started - SCENARIO.backdateMinutes * MIN;
    expect(Date.parse(entry!.lastSampleAt!)).toBeLessThan(onset);
    expect(Date.parse(alert!.startedAt) - Date.parse(entry!.lastSampleAt!)).toBe(5 * MIN);
    expect(view.ageSeconds!).toBeGreaterThanOrEqual(SCENARIO.backdateMinutes * 60);

    // Other generated sensors keep the grid-based "updated a moment ago".
    const other = small.floors[0].sensors.find((s) => s.id !== SENSOR)!.id;
    expect(presentFreshness(sensorFreshnessInput(response, other), now).status).toBe('fresh');

    // "Mark repaired": samples are back, the entry is gone, the value is fresh again.
    const repaired = await h.alerts(stopScenario(sim, 'sensor-offline', now + MIN), now + 2 * MIN);
    expect(repaired.sensorFreshness?.[SENSOR]).toBeUndefined();
    expect(presentFreshness(sensorFreshnessInput(repaired, SENSOR), now + 2 * MIN).status).toBe('fresh');
  });
});

describe('a real (fed) sensor that stopped', () => {
  const FED = 'w22-res-f116-hvac-2';
  const floor = floorOnly(westlake, FED);

  it('through the monitoring service: the time of its last stored reading, STALE with the offline alert', async () => {
    const h = harness(floor);
    const last = ONSET - 40 * MIN;
    h.state.real = new Map([[FED, bucketize(cadence(last - 6 * HOUR, last, 5 * MIN, 70))]]);
    const now = ONSET + 20_000;
    const response = await h.alerts({}, now);
    const entry = response.sensorFreshness?.[FED];
    expect(entry?.generated).toBeUndefined();
    expect(Math.abs(Date.parse(entry!.lastSampleAt!) - last)).toBeLessThan(5 * MIN);
    expect(response.alerts.some((a) => a.sensorId === FED && a.faultType === 'sensor-offline' && a.condition === 'active')).toBe(true);
    const input = sensorFreshnessInput(response, FED);
    expect(input.origin).toBe('real');
    const view = presentFreshness(input, now);
    expect(view.status).toBe('stale');
    expect(view.text).toMatch(/^STALE — last update 4\d min ago$/);
  });
});

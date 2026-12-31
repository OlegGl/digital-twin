/**
 * Early warnings as served by the API (`createPredictionService` on the
 * monitoring service, in-memory registry): per-visitor simulation, exclusion
 * of points that have an alert, real (ingested) sensors, the expected series
 * for charts — and above all that it is advisory: it never writes anything
 * and never changes what /api/alerts answers.
 */
import { describe, expect, it } from 'vitest';
import { getScenario } from '@/lib/monitoring/scenarios';
import { STEP_MS } from '@/lib/monitoring/series';
import type { SimulationState } from '@/lib/monitoring/types';
import { createPredictionService } from '@/lib/predict/service';
import { DAY0, HOUR, MIN, findSensor, floorOnly, westlake } from './helpers';
import { bucketize, cadence, harness } from './service-harness';

const CHILLER = getScenario('chiller-degradation').sensorId;
const NOW = DAY0 + 14 * HOUR + 2 * MIN;
/** The chiller fault two hours in: drifting, no alert yet. */
const drifting: SimulationState = { 'chiller-degradation': { startedAt: NOW - 2 * HOUR, runId: 'run-a' } };
/** The same scenario at the simulator's own backdate (8 h): its alert has fired. */
const alerted: SimulationState = { 'chiller-degradation': { startedAt: NOW - 8 * HOUR, runId: 'run-b' } };

function setup(building = westlake) {
  const h = harness(building);
  return { h, predict: createPredictionService(h.service) };
}

/** Deterministic normal noise. */
function gauss(seed: number) {
  let s = seed >>> 0;
  const u = () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  return () => Math.sqrt(-2 * Math.log(1 - u())) * Math.cos(2 * Math.PI * u());
}

describe('GET /api/predictions', () => {
  it('answers with the warnings, soonest first, and says it is advisory', async () => {
    const { predict } = setup();
    const both: SimulationState = { ...drifting, 'water-leak': { startedAt: NOW - 40 * MIN, runId: 'run-w' } };
    const body = (await predict.getPredictions(westlake.id, both, NOW))!;
    expect(body.buildingId).toBe(westlake.id);
    expect(body.generatedAt).toBe(new Date(NOW).toISOString());
    expect(body.advisory).toBe(true);
    expect(body.evaluated).toBe(265);
    // The drift has a time to its limit and comes first; the steady offset has none.
    expect(body.predictions.map((p) => [p.sensorId, p.kind])).toEqual([
      [CHILLER, 'drifting-up'],
      [getScenario('water-leak').sensorId, 'off-expected'],
    ]);
    const p = body.predictions[0];
    expect(Math.abs(Date.parse(p.breachAt!) - (NOW + p.etaHours! * HOUR))).toBeLessThan(MIN);
    expect(p.origin).toBe('test');
    expect(p.expectedDetail).toMatch(/generated fault-free profile/);
    expect(p.reason.length).toBeGreaterThan(20);
  });

  it('unknown building → null (the route answers 404)', async () => {
    const { predict } = setup();
    expect(await predict.getPredictions('nope', {}, NOW)).toBeNull();
    expect(await predict.getExpected('nope', CHILLER, NOW - HOUR, NOW, 5 * MIN, {}, NOW)).toBeNull();
  });

  it('each visitor sees the warnings of their own simulated faults only', async () => {
    const { predict } = setup();
    const mine = (await predict.getPredictions(westlake.id, drifting, NOW))!;
    const theirs = (await predict.getPredictions(westlake.id, {}, NOW))!;
    expect(mine.predictions.map((p) => p.sensorId)).toEqual([CHILLER]);
    expect(theirs.predictions).toEqual([]);
    // A scenario of another building in the cookie changes nothing here.
    const other = setup(floorOnly(westlake, CHILLER));
    expect((await other.predict.getPredictions(westlake.id, drifting, NOW))!.predictions).toHaveLength(1);
  });

  it('a point that already has an alert is not listed', async () => {
    const { h, predict } = setup();
    // Not recorded yet (nobody has asked /api/alerts): the live detection already excludes it.
    expect((await predict.getPredictions(westlake.id, alerted, NOW))!.predictions).toEqual([]);
    // Recorded and open.
    const open = await h.open(alerted, NOW);
    expect(open.map((a) => a.sensorId)).toEqual([CHILLER]);
    expect((await predict.getPredictions(westlake.id, alerted, NOW))!.predictions).toEqual([]);
    // Acknowledged: still an open alert.
    await h.act(alerted, NOW + MIN, open[0].id, 'acknowledge');
    expect((await predict.getPredictions(westlake.id, alerted, NOW + MIN))!.predictions).toEqual([]);
    // Resolved while the fault is still present: the fault is the alert engine's (it will re-raise it).
    await h.act(alerted, NOW + 2 * MIN, open[0].id, 'resolve', 'looking into it');
    expect((await predict.getPredictions(westlake.id, alerted, NOW + 2 * MIN))!.predictions).toEqual([]);
  });

  it('an unresolved alert whose fault has cleared still keeps its point off the list', async () => {
    const { h, predict } = setup(floorOnly(westlake, getScenario('water-leak').sensorId));
    const onset = NOW - 3 * HOUR;
    const leak: SimulationState = { 'water-leak': { startedAt: onset, runId: 'run-l' } };
    expect(await h.open(leak, NOW)).toHaveLength(1);
    // Repaired, then leaking again 40 minutes later while the first alert still awaits its resolve.
    const again: SimulationState = { 'water-leak': { startedAt: onset, endedAt: NOW + 10 * MIN, runId: 'run-l' } };
    const later = NOW + 30 * MIN;
    const open = await h.open(again, later);
    expect(open).toHaveLength(1);
    expect(open[0].condition).toBe('cleared');
    expect((await predict.getPredictions(westlake.id, again, later))!.predictions).toEqual([]);
    // It is the open alert that keeps it off: the read-only view names the sensor as "has an alert".
    const view = (await h.service.peek(westlake.id, again, later))!;
    expect([...view.alertSensorIds]).toEqual([getScenario('water-leak').sensorId]);
    // Once resolved (fault gone), the point is judged again like any other.
    await h.act(again, later + MIN, open[0].id, 'resolve', 'pipe replaced');
    expect([...(await h.service.peek(westlake.id, again, later + 2 * MIN))!.alertSensorIds]).toEqual([]);
  });
});

describe('advisory: predictions never write and never change the alerts', () => {
  it('no registry write of any kind — not even when a new alert is waiting to be recorded', async () => {
    const { h, predict } = setup();
    for (const simulation of [{}, drifting, alerted]) {
      for (let k = 0; k < 3; k++) {
        await predict.getPredictions(westlake.id, simulation, NOW + k * 5 * MIN);
        await predict.getExpected(westlake.id, CHILLER, NOW - 6 * HOUR, NOW, 5 * MIN, simulation, NOW + k * 5 * MIN);
      }
    }
    expect(h.store.reads).toBeGreaterThan(0);
    expect(h.store.writes).toBe(0);
    expect(h.store.saves).toBe(0);
    expect(h.store.purges).toBe(0);
    expect(h.store.records.size).toBe(0);
    expect(h.store.actions).toEqual([]);
  });

  it('does not re-raise, resolve or touch a recorded alert', async () => {
    const { h, predict } = setup();
    const [alert] = await h.open(alerted, NOW);
    await h.act(alerted, NOW + MIN, alert.id, 'resolve', 'done');
    const writes = h.store.writes;
    const snapshot = JSON.stringify([...h.store.records.values()]);
    // 20 minutes later the alert engine would re-raise it (fault still present) — predictions must not.
    await predict.getPredictions(westlake.id, alerted, NOW + 21 * MIN);
    await predict.getExpected(westlake.id, CHILLER, NOW - HOUR, NOW + 21 * MIN, 5 * MIN, alerted, NOW + 21 * MIN);
    expect(h.store.writes).toBe(writes);
    expect(JSON.stringify([...h.store.records.values()])).toBe(snapshot);
    expect(h.store.actions.map((a) => a.action)).toEqual(['resolve']);
  });

  it('/api/alerts answers exactly the same whether or not predictions were asked for first', async () => {
    for (const simulation of [{}, drifting, alerted]) {
      const plain = setup();
      const withPredictions = setup();
      await withPredictions.predict.getPredictions(westlake.id, simulation, NOW);
      await withPredictions.predict.getExpected(westlake.id, CHILLER, NOW - HOUR, NOW, 5 * MIN, simulation, NOW);
      const a = await plain.h.alerts(simulation, NOW);
      const b = await withPredictions.h.alerts(simulation, NOW);
      expect(b).toEqual(a);
      // … and again afterwards, interleaved.
      await withPredictions.predict.getPredictions(westlake.id, simulation, NOW + 5 * MIN);
      expect(await withPredictions.h.alerts(simulation, NOW + 5 * MIN)).toEqual(await plain.h.alerts(simulation, NOW + 5 * MIN));
      expect(withPredictions.h.store.writes).toBe(plain.h.store.writes);
    }
  });

  it('an early warning is not an alert: counts, statuses and the alert list stay empty', async () => {
    const { h, predict } = setup();
    expect((await predict.getPredictions(westlake.id, drifting, NOW))!.predictions).toHaveLength(1);
    const alerts = await h.alerts(drifting, NOW);
    expect(alerts.alerts).toEqual([]);
    expect(alerts.summary.open).toBe(0);
    expect(alerts.sensorStatus).toEqual({});
    expect(alerts.structureStatus).toEqual({});
  });

  it('keeps answering when the registry is down (live detection decides what is excluded)', async () => {
    const { h, predict } = setup();
    h.store.failing = true;
    expect((await predict.getPredictions(westlake.id, drifting, NOW))!.predictions.map((p) => p.sensorId)).toEqual([CHILLER]);
    expect((await predict.getPredictions(westlake.id, alerted, NOW))!.predictions).toEqual([]);
  });
});

describe('real (ingested) sensors: expected from the sensor\'s own history', () => {
  // A hotel corridor zone fed by the building every 5 minutes: 71 °F with a 2 °F daily swing and 0.2 °F of noise.
  const sensorId = 'w22-htl-f105-hvac-1';
  const building = floorOnly(westlake, sensorId);
  const normal = (t: number) => 71 + 2 * Math.sin((2 * Math.PI * t) / (24 * HOUR));

  function feed(h: ReturnType<typeof harness>, value: (t: number) => number, from = NOW - 48 * HOUR) {
    h.state.real = new Map([[sensorId, bucketize(cadence(from, NOW, STEP_MS, value))]]);
  }

  it('the sensor exists and has 62 – 80 °F limits', () => {
    const { sensor } = findSensor(westlake, sensorId);
    expect(sensor.alarm).toEqual({ low: 62, high: 80 });
  });

  it('tracking its usual daily shape → no warning (40 noise seeds)', async () => {
    for (let seed = 1; seed <= 40; seed++) {
      const { h, predict } = setup(building);
      const noise = gauss(seed);
      feed(h, (t) => normal(t) + 0.2 * noise());
      expect((await predict.getPredictions(westlake.id, {}, NOW))!.predictions).toEqual([]);
    }
  });

  it('drifting up 1.5 °F/h for two hours → an early warning marked real, with a history-based expected value', async () => {
    const { h, predict } = setup(building);
    const noise = gauss(9);
    const onset = NOW - 2 * HOUR;
    feed(h, (t) => normal(t) + 0.2 * noise() + Math.max(0, (t - onset) / HOUR) * 1.5);
    const body = (await predict.getPredictions(westlake.id, {}, NOW))!;
    expect(body.predictions).toHaveLength(1);
    const p = body.predictions[0];
    expect(p.sensorId).toBe(sensorId);
    expect(p.origin).toBe('real');
    expect(p.expectedBasis).toBe('history');
    expect(p.expectedDetail).toMatch(/own reading at the same time yesterday/);
    expect(p.kind).toBe('drifting-up');
    expect(p.slopePerHour).toBeGreaterThan(1.2);
    expect(p.slopePerHour).toBeLessThan(1.8);
    expect(p.limit!.value).toBe(80);
    // Truth: normal(t) + 3 + 1.5·h reaches 80 °F in roughly 3 – 4 h (the daily swing bends it a little).
    let truth = NaN;
    for (let t = NOW; t < NOW + 12 * HOUR; t += MIN) {
      if (normal(t) + ((t - onset) / HOUR) * 1.5 >= 80) {
        truth = (t - NOW) / HOUR;
        break;
      }
    }
    expect(Math.abs(p.etaHours! - truth)).toBeLessThan(1);
    expect(p.etaRangeHours![0]).toBeLessThanOrEqual(truth);
    expect(p.etaRangeHours![1]!).toBeGreaterThanOrEqual(truth);
    // Recorded nothing, raised nothing.
    expect(h.store.writes).toBe(0);
    expect(await h.open({}, NOW)).toEqual([]);
  });

  it('with only half a day of history the expected value falls back to the recent median', async () => {
    const { h, predict } = setup(building);
    const noise = gauss(4);
    const onset = NOW - 90 * MIN;
    feed(h, (t) => 71 + 0.15 * noise() + Math.max(0, (t - onset) / HOUR) * 2, NOW - 12 * HOUR);
    const body = (await predict.getPredictions(westlake.id, {}, NOW))!;
    expect(body.predictions).toHaveLength(1);
    expect(body.predictions[0].expectedDetail).toMatch(/median of this sensor's own recent readings/);
    expect(body.predictions[0].expected).toBeCloseTo(71, 0);
    expect(body.predictions[0].kind).toBe('drifting-up');
  });

  it('a real sensor that has just started reporting is not judged (no history, no warning)', async () => {
    const { h, predict } = setup(building);
    feed(h, (t) => 60 + ((t - (NOW - 2 * HOUR)) / HOUR) * 3, NOW - 2 * HOUR);
    const body = (await predict.getPredictions(westlake.id, {}, NOW))!;
    expect(body.predictions).toEqual([]);
    const generated = (await setup(building).predict.getPredictions(westlake.id, {}, NOW))!.evaluated;
    expect(body.evaluated).toBe(generated - 1);
  });

  it('a real sensor that has gone silent is offline, not "drifting"', async () => {
    const { h, predict } = setup(building);
    const onset = NOW - 2 * HOUR;
    h.state.real = new Map([[sensorId, bucketize(cadence(NOW - 48 * HOUR, NOW - 30 * MIN, STEP_MS, (t) => normal(t) + Math.max(0, (t - onset) / HOUR) * 1.5))]]);
    expect((await predict.getPredictions(westlake.id, {}, NOW))!.predictions).toEqual([]);
  });
});

describe('GET /api/predictions/expected — the expected line for a chart', () => {
  it('generated sensor: one point per interval with a band around it, marked test data', async () => {
    const { predict } = setup();
    const body = await predict.getExpected(westlake.id, CHILLER, NOW - 6 * HOUR, NOW, 15 * MIN, {}, NOW);
    if (!body || body === 'sensor-not-found') throw new Error('no expected series');
    expect(body.basis).toBe('profile');
    expect(body.origin).toBe('test');
    expect(body.detail).toMatch(/generated fault-free profile/);
    expect(body.points).toHaveLength(25);
    expect(body.points[0].timestamp).toBe(new Date(NOW - 6 * HOUR).toISOString());
    for (const p of body.points) {
      expect(p.low).toBeLessThan(p.expected);
      expect(p.high).toBeGreaterThan(p.expected);
      expect(p.expected).toBeGreaterThan(43.5);
      expect(p.expected).toBeLessThan(44.5);
    }
    expect(body.prediction).toBeUndefined();
    expect(body.projection).toBeUndefined();
  });

  it('with an early warning: the warning and a projection that runs from the last reading to the limit', async () => {
    const { predict } = setup();
    const body = await predict.getExpected(westlake.id, CHILLER, NOW - 6 * HOUR, NOW, 15 * MIN, drifting, NOW);
    if (!body || body === 'sensor-not-found') throw new Error('no expected series');
    const p = body.prediction!;
    expect(p.kind).toBe('drifting-up');
    const path = body.projection!;
    expect(path.length).toBeGreaterThan(10);
    // Starts at the latest grid reading (≈ expected + 0.7 °F) …
    expect(Date.parse(path[0].timestamp)).toBe(Math.floor(NOW / STEP_MS) * STEP_MS);
    expect(Math.abs(path[0].value - p.actual)).toBeLessThan(0.05);
    // … rises all the way …
    for (let i = 1; i < path.length; i++) expect(path[i].value).toBeGreaterThan(path[i - 1].value - 0.02);
    // … and ends at the limit, at the predicted time (within one 5-minute step).
    const end = path[path.length - 1];
    expect(end.value).toBeGreaterThanOrEqual(47.95);
    expect(end.value).toBeLessThan(48.1);
    expect(Math.abs(Date.parse(end.timestamp) - Date.parse(p.breachAt!))).toBeLessThanOrEqual(5 * MIN);
    // The expected line itself is the fault-free one: the simulated fault is not in it.
    const calm = await predict.getExpected(westlake.id, CHILLER, NOW - 6 * HOUR, NOW, 15 * MIN, {}, NOW);
    if (!calm || calm === 'sensor-not-found') throw new Error('no expected series');
    expect(body.points).toEqual(calm.points);
  });

  it('a point with an alert gets its expected line but no warning or projection', async () => {
    const { predict } = setup();
    const body = await predict.getExpected(westlake.id, CHILLER, NOW - 6 * HOUR, NOW, 15 * MIN, alerted, NOW);
    if (!body || body === 'sensor-not-found') throw new Error('no expected series');
    expect(body.points.length).toBe(25);
    expect(body.prediction).toBeUndefined();
    expect(body.projection).toBeUndefined();
  });

  it('status points have none; unknown sensors are reported as such; long ranges are thinned', async () => {
    const { predict } = setup();
    const fire = await predict.getExpected(westlake.id, 'w22-res-f207-fire-2', NOW - HOUR, NOW, 5 * MIN, {}, NOW);
    expect(fire).toMatchObject({ basis: null, points: [] });
    expect(await predict.getExpected(westlake.id, 'no-such-sensor', NOW - HOUR, NOW, 5 * MIN, {}, NOW)).toBe('sensor-not-found');
    const month = await predict.getExpected(westlake.id, CHILLER, NOW - 30 * 24 * HOUR, NOW, 5 * MIN, {}, NOW);
    if (!month || month === 'sensor-not-found') throw new Error('no expected series');
    expect(month.points.length).toBeLessThanOrEqual(2000);
    expect(month.points.length).toBeGreaterThan(1000);
  });

  it('a wide point covers its whole interval: the band holds every 5-minute value inside it', async () => {
    const { predict } = setup();
    const zone = 'w22-htl-f102-hvac-1';
    const fine = await predict.getExpected(westlake.id, zone, NOW - 4 * HOUR, NOW - 5 * MIN, 5 * MIN, {}, NOW);
    const wide = await predict.getExpected(westlake.id, zone, NOW - 4 * HOUR, NOW - 5 * MIN, 60 * MIN, {}, NOW);
    if (!fine || fine === 'sensor-not-found' || !wide || wide === 'sensor-not-found') throw new Error('no expected series');
    expect(wide.points).toHaveLength(4);
    for (const [k, w] of wide.points.entries()) {
      const inside = fine.points.slice(k * 12, k * 12 + 12);
      expect(w.low).toBeCloseTo(Math.min(...inside.map((p) => p.low)), 6);
      expect(w.high).toBeCloseTo(Math.max(...inside.map((p) => p.high)), 6);
    }
  });

  it('real sensor: the expected line comes from its own history and is marked real', async () => {
    const sensorId = 'w22-htl-f105-hvac-1';
    const { h, predict } = setup(floorOnly(westlake, sensorId));
    h.state.real = new Map([[sensorId, bucketize(cadence(NOW - 48 * HOUR, NOW, STEP_MS, (t) => 71 + 2 * Math.sin((2 * Math.PI * t) / (24 * HOUR))))]]);
    const body = await predict.getExpected(westlake.id, sensorId, NOW - 6 * HOUR, NOW, 15 * MIN, {}, NOW);
    if (!body || body === 'sensor-not-found') throw new Error('no expected series');
    expect(body.origin).toBe('real');
    expect(body.basis).toBe('history');
    expect(body.detail).toMatch(/same time yesterday/);
    expect(body.points.length).toBeGreaterThan(20);
    // Before the window there is no history to derive anything from.
    const old = await predict.getExpected(westlake.id, sensorId, NOW - 30 * 24 * HOUR, NOW - 29 * 24 * HOUR, 60 * MIN, {}, NOW);
    if (!old || old === 'sensor-not-found') throw new Error('no expected series');
    expect(old.points).toEqual([]);
  });
});

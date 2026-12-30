/**
 * Spec §2: real readings at any cadence, offline measured from the last
 * reading's timestamp, FIRE uses the maximum per bucket, offline is sticky.
 */
import { describe, expect, it } from 'vitest';
import { detectAlerts } from '@/lib/monitoring/engine';
import { buildSeries, type RealReadings } from '@/lib/monitoring/series';
import { startScenario } from '@/lib/monitoring/scenarios';
import { DAY0, findSensor, floorOnly, HOUR, MIN, westlake } from './helpers';
import { bucketize, cadence, harness } from './service-harness';

const NOW = DAY0 + 14 * HOUR + 2 * MIN + 20_000; // 14:02:20 — inside an open 5-minute bucket
const START = NOW - 48 * HOUR;
const ELEC = 'w22-rtl-f201-elec-1'; // 150 kW panel
const FIRE = 'w22-res-f207-fire-2';
const elecFloor = floorOnly(westlake, ELEC);
const fireFloor = floorOnly(westlake, FIRE);

const evaluate = (building: typeof westlake, now: number, real: RealReadings, known?: Set<string>) =>
  detectAlerts(building, buildSeries(building, now, {}, real, known));

describe('cadence', () => {
  it('reviewer repro: a real panel reporting every 10 min at 100 % for 3 h is an overload (critical)', () => {
    const readings = cadence(START + 90_000, NOW, 10 * MIN, (t) => (t >= NOW - 3 * HOUR ? 150 : 60));
    const alerts = evaluate(elecFloor, NOW, new Map([[ELEC, bucketize(readings)]]));
    expect(alerts.map((a) => `${a.faultType} ${a.severity} ${a.condition}`)).toEqual(['electrical-overload critical active']);
    expect(alerts[0].currentValue).toBe(150);
  });

  for (const minutes of [1, 5, 10, 15, 20, 30, 60]) {
    it(`a healthy sensor reporting every ${minutes} min raises no offline alerts in 48 h`, () => {
      const readings = cadence(START + 77_000, NOW, minutes * MIN, 60);
      // Evaluate at several points of the reporting cycle.
      for (const offset of [0, 4 * MIN, 9 * MIN, 14 * MIN, 19 * MIN, 37 * MIN, 59 * MIN]) {
        const now = NOW - offset;
        const upTo = readings.filter(([t]) => t <= now);
        expect(evaluate(elecFloor, now, new Map([[ELEC, bucketize(upTo)]])), `−${offset / MIN} min`).toEqual([]);
      }
    });
  }

  it('a slow sensor (every 20 min) still alarms: sustained overload is seen, and it is offline after missing two of its own intervals', () => {
    const overload = cadence(START + 30_000, NOW, 20 * MIN, (t) => (t >= NOW - 2 * HOUR ? 140 : 60));
    expect(evaluate(elecFloor, NOW, new Map([[ELEC, bucketize(overload)]])).map((a) => a.faultType)).toEqual(['electrical-overload']);
    const silent = cadence(START + 30_000, NOW - 41 * MIN, 20 * MIN, 60);
    const lastReading = silent[silent.length - 1][0];
    expect(evaluate(elecFloor, lastReading + 39 * MIN, new Map([[ELEC, bucketize(silent)]]))).toEqual([]);
    expect(evaluate(elecFloor, lastReading + 40 * MIN, new Map([[ELEC, bucketize(silent)]])).map((a) => a.faultType)).toEqual(['sensor-offline']);
  });

  it('reviewer repro: the still-open bucket is not counted as a missing sample', () => {
    // Readings at :04:50 of every 5-minute bucket; now is 20 s into a new bucket that has none yet.
    const readings = cadence(START + 4 * MIN + 50_000, NOW, 5 * MIN, (t) => (t > NOW - 40 * MIN ? 130 : 60));
    const alerts = evaluate(elecFloor, NOW, new Map([[ELEC, bucketize(readings)]]));
    expect(alerts.map((a) => `${a.faultType} ${a.condition}`)).toEqual(['electrical-overload active']);
    expect(alerts[0].currentValue).toBe(130);
  });
});

describe('offline gap is measured from the timestamp of the last reading', () => {
  const last = DAY0 + 12 * HOUR + 4 * MIN + 50_000; // 12:04:50
  const readings = new Map([[ELEC, bucketize(cadence(last - 47 * HOUR, last, 5 * MIN, 60))]]);

  it('reviewer repro: not offline just over 10 minutes after the last reading', () => {
    for (const after of [5 * MIN, 10 * MIN + 20_000, 12 * MIN, 14 * MIN + 59_000]) {
      expect(evaluate(elecFloor, last + after, readings), `+${after / 1000} s`).toEqual([]);
    }
  });

  it('offline at 15 minutes; the id does not change afterwards; current value is null', () => {
    const [first] = evaluate(elecFloor, last + 15 * MIN, readings);
    expect(first.faultType).toBe('sensor-offline');
    expect(first.severity).toBe('warning');
    expect(first.condition).toBe('active');
    expect(first.currentValue).toBeNull();
    for (const after of [15 * MIN + 1, 16 * MIN, 21 * MIN, 3 * HOUR, 30 * HOUR]) {
      const alerts = evaluate(elecFloor, last + after, readings);
      expect(alerts.map((a) => a.id), `+${after / MIN} min`).toEqual([first.id]);
    }
  });

  it('a silent sensor raises only sensor-offline; it clears when readings resume', () => {
    const resumed = new Map([[ELEC, bucketize([...cadence(last - 47 * HOUR, last, 5 * MIN, 60), ...cadence(last + 50 * MIN, last + 80 * MIN, 5 * MIN, 60)])]]);
    const alerts = evaluate(elecFloor, last + 80 * MIN + 10_000, resumed);
    expect(alerts.map((a) => `${a.faultType} ${a.condition}`)).toEqual(['sensor-offline cleared']);
    expect(alerts[0].currentValue).toBe(60);
  });

  it('a FIRE point silent for 60 minutes is critical', () => {
    const fire = new Map([[FIRE, bucketize(cadence(last - 47 * HOUR, last, 5 * MIN, 0))]]);
    expect(evaluate(fireFloor, last + 59 * MIN, fire).map((a) => `${a.faultType} ${a.severity}`)).toEqual(['sensor-offline warning']);
    expect(evaluate(fireFloor, last + 60 * MIN, fire).map((a) => `${a.faultType} ${a.severity}`)).toEqual(['sensor-offline critical']);
  });
});

describe('FIRE points use the maximum reading of a bucket', () => {
  it('reviewer repro: a 30-second alarm inside a bucket of normal readings is an alarm', () => {
    const alarmAt = NOW - 33 * MIN;
    const readings = cadence(START + 10_000, NOW, 30_000, (t) => (t >= alarmAt && t < alarmAt + 30_000 ? 1 : 0));
    const buckets = bucketize(readings);
    const hit = buckets.find((b) => b.max === 1)!;
    expect(hit.avg).toBeLessThan(1); // averaged away…
    const alerts = evaluate(fireFloor, NOW, new Map([[FIRE, buckets]]));
    expect(alerts.map((a) => `${a.faultType} ${a.severity} ${a.condition}`)).toEqual(['fire-alarm critical cleared']);
  });

  it('other sensor types use the mean of the bucket', () => {
    // One 150 kW spike per bucket among 60 kW readings: the mean stays below 80 %.
    const readings = cadence(START + 10_000, NOW, 30_000, (t) => (t % (5 * MIN) < 30_000 ? 150 : 60));
    expect(evaluate(elecFloor, NOW, new Map([[ELEC, bucketize(readings)]]))).toEqual([]);
  });
});

describe('offline is sticky', () => {
  it('reviewer repro: a sensor that has delivered real readings and has been silent for more than 48 h is offline, not synthetic-healthy', () => {
    const { sensor } = findSensor(westlake, ELEC);
    expect(sensor.type).toBe('ELECTRICAL');
    // Never seen real readings → synthetic, healthy.
    expect(evaluate(elecFloor, NOW, new Map())).toEqual([]);
    // Known to be a real sensor, nothing in the window → offline.
    const alerts = evaluate(elecFloor, NOW, new Map(), new Set([ELEC]));
    expect(alerts.map((a) => `${a.faultType} ${a.sensorId} ${a.condition}`)).toEqual([`sensor-offline ${ELEC} active`]);
    expect(alerts[0].currentValue).toBeNull();
  });

  it('through the service: the alert is shared (real telemetry), keeps its id for days and clears when readings resume', async () => {
    const h = harness(elecFloor);
    const last = DAY0 + 6 * HOUR + 30_000;
    h.state.real = new Map([[ELEC, bucketize(cadence(last - 40 * HOUR, last, 5 * MIN, 60))]]);
    expect(await h.open({}, last + 10 * MIN)).toEqual([]);
    const [first] = await h.open({}, last + 20 * MIN);
    expect(first.faultType).toBe('sensor-offline');
    // Acknowledged by one operator, seen by everyone — including someone running a simulation elsewhere.
    expect((await h.act({}, last + 21 * MIN, first.id, 'acknowledge')).status).toBe('ok');
    const other = await h.open(startScenario({}, 'fire-alarm', last), last + 22 * MIN);
    expect(other.find((a) => a.id === first.id)?.workflow).toBe('acknowledged');
    expect([...h.store.records.values()].map((r) => r.scope)).toContain('');

    // Three days of silence: the readings have left the window entirely.
    for (const hours of [30, 47, 49, 72, 100]) {
      const now = last + hours * HOUR;
      h.state.real = new Map([[ELEC, bucketize(cadence(last - 40 * HOUR, last, 5 * MIN, 60).filter(([t]) => t >= now - 48 * HOUR))]]);
      if (h.state.real.get(ELEC)!.length === 0) h.state.real = new Map();
      const alerts = await h.open({}, now);
      expect(alerts.map((a) => `${a.id} ${a.condition} ${a.workflow}`), `+${hours} h`).toEqual([`${first.id} active acknowledged`]);
    }
    // Readings resume.
    const back = last + 101 * HOUR;
    h.state.real = new Map([[ELEC, bucketize(cadence(back, back + 20 * MIN, 5 * MIN, 61))]]);
    const [cleared] = await h.open({}, back + 20 * MIN + 5_000);
    expect(cleared.id).toBe(first.id);
    expect(cleared.condition).toBe('cleared');
    expect(cleared.currentValue).toBe(61);
  });
});

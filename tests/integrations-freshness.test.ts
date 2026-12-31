/** Freshness: how old a value is and how it is shown — fresh, late, STALE. */
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { FeedFreshness, Freshness } from '@/components/Freshness';
import { sensorOrigin } from '@/components/DataOrigin';
import { NO_READING_LABEL, presentFreshness, sensorFreshnessInput, sensorFreshnessOf } from '@/lib/integrations/sensorFreshness';
import { markTestSensors, generatedSensorIds, forgetGeneratedSensors } from '@/lib/integrations/testOrigin';
import { detectAlerts } from '@/lib/monitoring/engine';
import { buildSeries, latestValues } from '@/lib/monitoring/series';
import { DAY0, HOUR, MIN, floorOnly, westlake } from './helpers';
import { bucketize, cadence } from './service-harness';

const NOW = DAY0 + 14 * HOUR + 2 * MIN + 20_000;
const iso = (t: number) => new Date(t).toISOString();
const SENSOR = 'w22-res-f116-hvac-2';
const floor = floorOnly(westlake, SENSOR);
const ago = (minutes: number, cadenceSeconds = 300, extra = {}) =>
  presentFreshness({ observedAt: iso(NOW - minutes * MIN), expectedCadenceSeconds: cadenceSeconds, ...extra }, NOW);

describe('presentFreshness', () => {
  it('fresh up to 1.5 intervals, late up to 3, stale beyond', () => {
    expect(ago(3)).toEqual({ status: 'fresh', ageSeconds: 180, text: 'updated 3 min ago', short: '3 min ago' });
    expect(ago(7.5).status).toBe('fresh');
    expect(ago(8)).toMatchObject({ status: 'late', text: 'Late — updated 8 min ago', short: 'Late · 8 min ago' });
    expect(ago(15).status).toBe('late');
    expect(ago(16)).toMatchObject({ status: 'stale', text: 'STALE — last update 16 min ago', short: 'STALE · 16 min ago' });
    expect(ago(120).text).toBe('STALE — last update 2 h ago');
  });

  it('an explicit stale-after (the offline rule\'s threshold) wins, boundary included', () => {
    expect(ago(14.9, 300, { staleAfterSeconds: 900 }).status).toBe('late');
    expect(ago(15, 300, { staleAfterSeconds: 900 }).status).toBe('stale');
    // A sensor reporting every 20 min is offline after two intervals — and stale then, not after three.
    expect(ago(35, 1200, { staleAfterSeconds: 2400 }).status).toBe('late');
    expect(ago(40, 1200, { staleAfterSeconds: 2400 }).status).toBe('stale');
  });

  it('uses the verb it is given', () => {
    expect(presentFreshness({ observedAt: iso(NOW - 2 * MIN), expectedCadenceSeconds: 600 }, NOW, 'checked').text).toBe('checked 2 min ago');
    expect(presentFreshness({ observedAt: iso(NOW - 5 * HOUR), expectedCadenceSeconds: 600 }, NOW, 'checked').text).toBe('STALE — last checked 5 h ago');
  });

  it('nothing observed: "no data yet", or STALE for a sensor that is known to report', () => {
    expect(presentFreshness({ observedAt: null, expectedCadenceSeconds: 300 }, NOW)).toMatchObject({ status: 'unknown', text: 'no data yet' });
    expect(presentFreshness({ observedAt: null, expectedCadenceSeconds: 300, staleWhenMissing: true, missingLabel: NO_READING_LABEL }, NOW)).toMatchObject({
      status: 'stale',
      text: 'STALE — no reading in the last 48 h',
    });
    expect(presentFreshness({ observedAt: iso(NOW - MIN), expectedCadenceSeconds: null }, NOW)).toMatchObject({ status: 'unknown', text: 'updated 1 min ago' });
  });
});

describe('<Freshness>', () => {
  const html = (minutes: number, props: Record<string, unknown> = {}) =>
    renderToStaticMarkup(createElement(Freshness, { observedAt: iso(NOW - minutes * MIN), expectedCadenceSeconds: 300, now: NOW, ...props }));

  it('fresh: quiet gray text, no icon', () => {
    const out = html(3);
    expect(out).toContain('data-freshness="fresh"');
    expect(out).toContain('updated 3 min ago');
    expect(out).toContain('text-gray-500');
    expect(out).not.toContain('<svg');
  });

  it('late: an amber clock icon and the word "Late" — not colour alone', () => {
    const out = html(10);
    expect(out).toContain('data-freshness="late"');
    expect(out).toContain('Late — updated 10 min ago');
    expect(out).toContain('<svg');
    expect(out).toContain('text-amber-300');
  });

  it('stale: a prominent label with an icon and the word STALE', () => {
    const out = html(120);
    expect(out).toContain('data-freshness="stale"');
    expect(out).toContain('STALE — last update 2 h ago');
    expect(out).toContain('<svg');
    expect(out).toContain('font-semibold');
    expect(out).toContain('role="status"');
  });

  it('compact rows keep the state word and put the full text in the tooltip', () => {
    const out = html(120, { compact: true });
    expect(out).toContain('STALE · 2 h ago');
    expect(out).toContain('title="STALE — last update 2 h ago"');
  });

  it('never uses violet (reserved for the test-data mark)', () => {
    for (const m of [1, 10, 120]) expect(html(m)).not.toMatch(/violet/);
  });

  it('a public feed: the weather station\'s observed time, the others\' last check', () => {
    const feed = (topic: 'weather' | 'outages', minutes: number) =>
      renderToStaticMarkup(createElement(FeedFreshness, {
        topic,
        data: {
          weather: { status: 'ok', source: { name: 'NWS', url: '', cadence: '' }, fetchedAt: iso(NOW), data: { observedAt: iso(NOW - minutes * MIN) } },
          outages: { status: 'ok', source: { name: 'SCL', url: '', cadence: '' }, fetchedAt: iso(NOW - minutes * MIN), data: {} },
        } as never,
      }));
    // `now` is the shared clock, which is 0 during a server render: nothing is shown rather than a wrong age.
    expect(feed('weather', 40)).toBe('');
    expect(feed('outages', 2)).toBe('');
  });
});

describe('per-sensor freshness from the series the alert engine evaluates', () => {
  const readingsUntil = (last: number, every = 5 * MIN) => new Map([[SENSOR, bucketize(cadence(NOW - 6 * HOUR, last, every, 70))]]);

  it('a generated sensor has no entry: its age is its last sample on the 5-minute grid', () => {
    const series = buildSeries(floor, NOW, {});
    expect(sensorFreshnessOf(series, NOW)).toEqual({});
    const input = sensorFreshnessInput({ generatedAt: iso(NOW) }, SENSOR);
    expect(input).toMatchObject({ observedAt: iso(DAY0 + 14 * HOUR), expectedCadenceSeconds: 300, origin: 'generated' });
    expect(presentFreshness(input, NOW)).toMatchObject({ status: 'fresh', text: 'updated 2 min ago' });
  });

  it('a fed sensor reports its last reading and its own cadence', () => {
    const last = NOW - 90_000;
    const series = buildSeries(floor, NOW, {}, readingsUntil(last));
    const entry = sensorFreshnessOf(series, NOW)[SENSOR];
    expect(entry.expectedCadenceSeconds).toBe(300);
    expect(entry.staleAfterSeconds).toBe(900);
    expect(Math.abs(Date.parse(entry.lastSampleAt!) - last)).toBeLessThan(5 * MIN);
    expect(presentFreshness(sensorFreshnessInput({ generatedAt: iso(NOW), sensorFreshness: { [SENSOR]: entry } }, SENSOR), NOW).status).toBe('fresh');
  });

  it('a fed sensor that stops reporting goes late, then STALE exactly when the "sensor offline" alert is raised', () => {
    const lastReading = NOW - 6 * HOUR + 60 * 5 * MIN; // the readings end here
    const readings = readingsUntil(lastReading);
    const states: string[] = [];
    for (const minutes of [2, 6, 9, 12, 14, 16, 20, 45]) {
      const now = lastReading + minutes * MIN;
      const series = buildSeries(floor, now, {}, readings);
      const entry = sensorFreshnessOf(series, now)[SENSOR];
      const view = presentFreshness(sensorFreshnessInput({ generatedAt: iso(now), sensorFreshness: { [SENSOR]: entry } }, SENSOR), now);
      const offlineAlert = detectAlerts(floor, series).some((a) => a.faultType === 'sensor-offline' && a.sensorId === SENSOR);
      const offlineValue = latestValues(series)[SENSOR] === null;
      states.push(`${minutes}:${view.status}`);
      // STALE ⇔ the engine itself treats the sensor as not reporting.
      expect(view.status === 'stale', `${minutes} min`).toBe(offlineValue);
      if (offlineAlert) expect(view.status, `${minutes} min`).toBe('stale');
    }
    expect(states).toEqual(['2:fresh', '6:fresh', '9:late', '12:late', '14:late', '16:stale', '20:stale', '45:stale']);
  });

  it('a slow sensor (every 20 min) is judged by its own cadence', () => {
    const lastReading = NOW - 30 * MIN;
    const series = buildSeries(floor, NOW, {}, readingsUntil(lastReading, 20 * MIN));
    const entry = sensorFreshnessOf(series, NOW)[SENSOR];
    expect(entry.expectedCadenceSeconds).toBe(1200);
    expect(entry.staleAfterSeconds).toBe(2400);
  });

  it('a known sensor with no reading in the window is STALE, not "no data yet"', () => {
    const series = buildSeries(floor, NOW, {}, new Map(), new Set([SENSOR]));
    const entry = sensorFreshnessOf(series, NOW)[SENSOR];
    expect(entry.lastSampleAt).toBeNull();
    expect(presentFreshness(sensorFreshnessInput({ generatedAt: iso(NOW), sensorFreshness: { [SENSOR]: entry } }, SENSOR), NOW)).toMatchObject({
      status: 'stale',
      text: 'STALE — no reading in the last 48 h',
    });
  });
});

describe('generated device traffic keeps the test-data mark', () => {
  it('a sensor fed by generated traffic leaves realSensorIds (green plug) for testSensorIds (violet flask)', () => {
    const response = { buildingId: 'b', realSensorIds: ['real-1', 'sim-1'] };
    const marked = markTestSensors(response, ['sim-1', 'not-fed']);
    expect(marked).toEqual({ buildingId: 'b', realSensorIds: ['real-1'], testSensorIds: ['sim-1'] });
    expect(sensorOrigin(marked, 'sim-1')).toBe('test');
    expect(sensorOrigin(marked, 'real-1')).toBe('real');
    expect(response.realSensorIds).toEqual(['real-1', 'sim-1']); // not mutated
  });

  it('genuinely fed sensors are untouched when nothing is generated', () => {
    const response = { buildingId: 'b', realSensorIds: ['real-1'] };
    expect(markTestSensors(response, [])).toBe(response);
    expect(markTestSensors(response, ['other'])).toBe(response);
  });

  it('its freshness still comes from its stored readings, with a generated origin', () => {
    const data = {
      generatedAt: iso(NOW),
      testSensorIds: [SENSOR],
      sensorFreshness: { [SENSOR]: { lastSampleAt: iso(NOW - 30 * MIN), expectedCadenceSeconds: 300, staleAfterSeconds: 900 } },
    };
    const input = sensorFreshnessInput(data, SENSOR);
    expect(input.origin).toBe('generated');
    expect(presentFreshness(input, NOW).status).toBe('stale');
  });

  it('the lookup is cached, and a failing database keeps the last known answer', async () => {
    forgetGeneratedSensors();
    let calls = 0;
    let fail = false;
    const lookup = {
      generatedSensorIds: async () => {
        calls++;
        if (fail) throw new Error('database unavailable');
        return ['sim-1'];
      },
    };
    expect(await generatedSensorIds('b1', lookup, 1000)).toEqual(['sim-1']);
    expect(await generatedSensorIds('b1', lookup, 5000)).toEqual(['sim-1']);
    expect(calls).toBe(1);
    fail = true;
    expect(await generatedSensorIds('b1', lookup, 60_000)).toEqual(['sim-1']);
    expect(await generatedSensorIds('b2', lookup, 60_000)).toEqual([]);
    expect(await generatedSensorIds('b3', null, 60_000)).toEqual([]);
  });
});

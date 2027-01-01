/**
 * Final operator acceptance pass: history never collapses, numbers agree on
 * one screen, text follows the stage (present / returned to normal), long-range
 * telemetry keeps short excursions, synthetic gas follows local service hours.
 */
import { describe, expect, it } from 'vitest';
import { createTelemetrySampler, generateTelemetry, generateTelemetryBuckets } from '@/data/telemetry';
import { formatDuration } from '@/lib/monitoring/content';
import { getScenario, SCENARIOS, stopScenario } from '@/lib/monitoring/scenarios';
import { historyId } from '@/lib/monitoring/serviceCore';
import type { Alert, FaultBehaviour, ScenarioId, SimulationState } from '@/lib/monitoring/types';
import { SensorType } from '@/types';
import { DAY, DAY0, evaluate, findSensor, floorOnly, HOUR, MIN, TIMES_OF_DAY, westlake } from './helpers';
import { harness } from './service-harness';

const T0 = DAY0 + 14 * HOUR + 3 * MIN + 17_000;
const run = (id: ScenarioId, startedAt: number, runId: string, endedAt?: number): SimulationState => ({
  [id]: { startedAt, runId, ...(endedAt !== undefined ? { endedAt } : {}) },
});
const started = (id: ScenarioId, now = T0, runId = `run-${id}`) => run(id, now - getScenario(id).backdateMinutes * MIN, runId);
const textOf = (a: Alert) => [a.title, a.summary, ...a.evidence, a.impact, a.threshold?.label ?? ''].join(' | ');

describe('M2 — simulation history never collapses', () => {
  it('two runs of the same scenario in the same 5-minute slot: resolve both → Resolved shows two, each with its own note', async () => {
    const h = harness(westlake);
    const get = async (sim: SimulationState, t: number, history: string[]) => {
      h.state.now = t;
      return (await h.service.getAlerts('2200-westlake', sim, t, history))!.response;
    };
    const act = (sim: SimulationState, t: number, history: string[], alertId: string, action: 'resolve' | 'note' | 'acknowledge', note?: string) => {
      h.state.now = t;
      return h.service.applyAction({ buildingId: '2200-westlake', alertId, action, actor: 'Dana', ...(note ? { note } : {}) }, sim, t, history);
    };

    // Run one.
    const one = started('fire-alarm', T0, 'run-one');
    const [first] = (await get(one, T0, [])).alerts;
    expect(first.id.startsWith('fire-alarm:w22-res-f207-fire-2:')).toBe(true);
    await act(one, T0 + 10_000, [], first.id, 'resolve', 'RUN-ONE');

    // Restarted 30 s later — same slot, same alert id — with run one now in the history cookie.
    const two = run('fire-alarm', one['fire-alarm']!.startedAt + 30_000, 'run-two');
    const during = await get(two, T0 + 40_000, ['run-one']);
    expect(during.alerts.map((a) => `${a.workflow} ${a.condition}`)).toEqual(['new active', 'resolved cleared']);
    const [live, old] = during.alerts;
    expect(live.id).toBe(first.id); // the public id format of the current alert is unchanged
    expect(old.id).toBe(historyId(first.id, 'run-one'));
    expect(old.id).toBe(`${first.id}~run-one`);
    expect(old.actions.map((a) => a.note)).toEqual(['RUN-ONE']);
    expect(old.actions.every((a) => a.alertId === old.id)).toBe(true);
    expect(live.actions).toEqual([]);
    expect(during.summary.open).toBe(1);

    await act(two, T0 + 50_000, ['run-one'], live.id, 'resolve', 'RUN-TWO');
    const both = await get(two, T0 + 60_000, ['run-one']);
    expect(both.alerts.map((a) => a.workflow)).toEqual(['resolved', 'resolved']);
    expect(both.alerts.map((a) => a.actions.map((x) => x.note).join()).sort()).toEqual(['RUN-ONE', 'RUN-TWO']);
    expect(new Set(both.alerts.map((a) => a.id)).size).toBe(2);

    // After a reset both are history, both still there, still distinguishable.
    const after = await get({}, T0 + 2 * MIN, ['run-one', 'run-two']);
    expect(after.summary.open).toBe(0);
    expect(after.alerts.map((a) => a.id).sort()).toEqual([`${first.id}~run-one`, `${first.id}~run-two`]);
    expect(after.alerts.map((a) => a.actions[0].note).sort()).toEqual(['RUN-ONE', 'RUN-TWO']);

    // A note on a history alert lands on that one, not on its twin.
    const noted = await act({}, T0 + 3 * MIN, ['run-one', 'run-two'], `${first.id}~run-one`, 'note', 'follow-up for run one');
    expect(noted.status === 'ok' && noted.alert.id).toBe(`${first.id}~run-one`);
    const final = await get({}, T0 + 4 * MIN, ['run-one', 'run-two']);
    const byId = new Map(final.alerts.map((a) => [a.id, a.actions.map((x) => x.note)]));
    expect(byId.get(`${first.id}~run-one`)).toEqual(['RUN-ONE', 'follow-up for run one']);
    expect(byId.get(`${first.id}~run-two`)).toEqual(['RUN-TWO']);
    expect(h.store.actions.filter((a) => a.scope === 'run-one')).toHaveLength(2);
    expect(h.store.actions.every((a) => a.alertId === first.id)).toBe(true); // stored under the plain id, in its scope
  });

  it('the resolved alert of an earlier run stays listed while a new run of the same scenario is active — in any slot', async () => {
    for (const gap of [20_000, 4 * MIN, 17 * MIN, 3 * HOUR]) {
      const h = harness(westlake);
      const one = started('gas-leak', T0, 'run-one');
      h.state.now = T0;
      const [first] = (await h.service.getAlerts('2200-westlake', one, T0))!.response.alerts;
      await h.service.applyAction({ buildingId: '2200-westlake', alertId: first.id, action: 'resolve', actor: 'Dana', note: 'x' }, stopScenario(one, 'gas-leak', T0 + 5_000), T0 + 10_000);
      const t = T0 + gap + 20_000;
      h.state.now = t;
      const r = (await h.service.getAlerts('2200-westlake', started('gas-leak', T0 + gap, 'run-two'), t, ['run-one']))!.response;
      expect(r.alerts.map((a) => a.workflow), `restart after ${gap / 1000} s`).toEqual(['new', 'resolved']);
      expect(r.alerts[0].id.startsWith('gas-leak:w22-htl-f101-gas-1:')).toBe(true);
      expect(r.alerts[0].id).not.toContain('~');
      expect(r.alerts[1].id).toBe(`${first.id}~run-one`);
    }
  });
});

describe('M3 — numbers agree on one screen', () => {
  it('durations are whole minutes rounded down, like the UI\'s "started … ago"', () => {
    expect(formatDuration(8 * MIN + 59_000)).toBe('8 min');
    expect(formatDuration(59_999)).toBe('0 min');
    expect(formatDuration(HOUR + 26 * MIN + 59_999)).toBe('1 h 26 min');
    expect(formatDuration(2 * HOUR)).toBe('2 h');
    for (const scenario of SCENARIOS) {
      // 40 s past a minute boundary: rounding to nearest would read one minute ahead.
      const now = DAY0 + 9 * HOUR + 2 * MIN + 40_000;
      const [a] = evaluate(westlake, now, started(scenario.id, now));
      const uiMinutes = Math.floor((now - new Date(a.startedAt).getTime()) / 60_000);
      const ui = uiMinutes < 60 ? `${uiMinutes} min` : uiMinutes % 60 ? `${Math.floor(uiMinutes / 60)} h ${uiMinutes % 60} min` : `${Math.floor(uiMinutes / 60)} h`;
      for (const m of textOf(a).matchAll(/\b(?:for|over) ((?:\d+ h(?: \d+ min)?)|(?:\d+ min))/g)) {
        if (['10 min', '15 min', '20 min', '30 min', '60 min'].includes(m[1])) continue; // rule times
        expect(m[1], `${scenario.id}: ${textOf(a)}`).toBe(ui);
      }
    }
  });

  for (const scenario of SCENARIOS) {
    it(`${scenario.id}: after return to normal the duration is fixed at clearedAt − startedAt, the peak does not shrink, and nothing is "latest"`, async () => {
      const h = harness(floorOnly(westlake, scenario.sensorId));
      const sim = started(scenario.id);
      // Polled every 10 s for a while, as the UI does; the last active figures are what the operator saw.
      let lastActive!: Alert;
      for (let t = T0; t <= T0 + 2 * MIN; t += 10_000) [lastActive] = (await h.alerts(sim, t)).alerts;
      const repairedAt = T0 + 2 * MIN + 4_000;
      const stopped = stopScenario(sim, scenario.id, repairedAt);
      const first = (await h.alerts(stopped, repairedAt + 3_000)).alerts[0];
      expect(first.condition).toBe('cleared');
      const lasted = formatDuration(new Date(first.clearedAt!).getTime() - new Date(first.startedAt).getTime());

      const peakOf = (a: Alert) => [...textOf(a).matchAll(/(?:[Pp]eak(?:ed at)?|highest|warmed to|drifted up to) (-?\d+(?:\.\d+)?)(?![\d.]| %)/g)].map((m) => Number(m[1]));
      for (const dt of [3_000, 13_000, 4 * MIN, 6 * MIN, 40 * MIN, 5 * HOUR]) {
        const [a] = (await h.alerts(stopped, repairedAt + dt)).alerts;
        const text = textOf(a);
        const label = `${scenario.id} +${dt / 1000} s: ${text}`;
        expect(a.clearedAt, label).toBe(first.clearedAt);
        // The summary does not keep counting to the next grid sample.
        for (const m of text.matchAll(/\b(?:for|over) ((?:\d+ h(?: \d+ min)?)|(?:\d+ min))/g)) {
          if (['10 min', '15 min', '20 min', '30 min', '60 min'].includes(m[1])) continue;
          expect(m[1], label).toBe(lasted);
        }
        expect(text, label).not.toMatch(/[Ll]atest|\bis at\b|\bis reading\b|has not reported|still in alarm/);
        // Every stated peak is the same figure, and at least what was last seen while active.
        const peaks = peakOf(a);
        expect(new Set(peaks).size, label).toBeLessThanOrEqual(1);
        const sawRising = ['hvac-zone-overheat', 'refrigeration-loss', 'chiller-degradation', 'water-leak', 'electrical-overload', 'gas-leak'].includes(scenario.id);
        if (sawRising) {
          expect(peaks.length, label).toBeGreaterThan(0);
          const shown = Math.round(lastActive.currentValue! * 10) / 10;
          expect(peaks[0], label).toBeGreaterThanOrEqual(shown);
        }
        // The text of a cleared alert no longer changes.
        expect(text, label).toBe(textOf(first));
      }
    });
  }

  it('differences are the printed figures subtracted: "a against b — c above" always adds up', () => {
    const checked: string[] = [];
    for (const [, offset] of TIMES_OF_DAY) {
      for (const seconds of [0, 17, 143, 271]) {
        const now = DAY0 + offset + seconds * 1000;
        for (const id of ['gas-leak', 'water-leak', 'chiller-degradation'] as const) {
          const sim = started(id, now);
          const stopped = stopScenario(sim, id, now + 30_000);
          for (const [a] of [evaluate(westlake, now, sim), evaluate(westlake, now + 40_000, stopped)]) {
            for (const line of a.evidence) {
              const m = /(-?\d+(?:\.\d+)?) \S+ against (?:a normal |a baseline of )?(-?\d+(?:\.\d+)?) [^—]*— (-?\d+(?:\.\d+)?) /.exec(line);
              if (!m) continue;
              checked.push(line);
              expect(Number(m[3]), line).toBeCloseTo(Number(m[1]) - Number(m[2]), 5);
            }
          }
        }
      }
    }
    expect(checked.length).toBeGreaterThanOrEqual(60);
  });

  it('chiller: one rate in summary and evidence, and the projection can be followed from the figures given', () => {
    for (const [, offset] of TIMES_OF_DAY) {
      const now = DAY0 + offset + 4 * MIN + 9_000;
      const [a] = evaluate(westlake, now, started('chiller-degradation', now));
      const rates = [...textOf(a).matchAll(/(\d+\.\d{2}) °F\/h/g)].map((m) => m[1]).filter((r) => r !== '0.20');
      expect(rates.length).toBeGreaterThanOrEqual(3); // summary, "rising … since the drift began", projection line
      expect(new Set(rates).size, textOf(a)).toBe(1);
      const rate = Number(rates[0]);
      expect(rate).toBeGreaterThan(0.3);
      expect(rate).toBeLessThan(0.4);
      // "<now> now, rising <rate>[; the normal daily pattern adds/takes off <x> by then]: the 48 °F limit is reached in <t>."
      const line = a.evidence.find((l) => /limit is reached in/.test(l))!;
      const m = /^(-?\d+(?:\.\d+)?) °F now, rising \d+\.\d{2} °F\/h(?:; the normal daily pattern (adds|takes off) (\d+(?:\.\d+)?) °F by then)?: the 48 °F limit is reached in (.+)\.$/.exec(line)!;
      expect(m, line).not.toBeNull();
      const swing = m[2] ? (m[2] === 'adds' ? 1 : -1) * Number(m[3]) : 0;
      const hours = (48 - Number(m[1]) - swing) / rate;
      const ahead = (new Date(a.prediction!.breachAt).getTime() - now) / HOUR;
      expect(Math.abs(hours - ahead), `${line} → ${hours.toFixed(2)} h vs ${ahead.toFixed(2)} h`).toBeLessThan(0.5);
      expect(m[4]).toBe(formatDuration(new Date(a.prediction!.breachAt).getTime() - now));
      expect(a.prediction!.label).toContain(m[4]);
      expect(a.summary).toContain(m[4]);
      expect(Number(m[1])).toBeCloseTo(Math.round(a.currentValue! * 10) / 10, 5);
    }
  });
});

describe('m1 — text follows the stage', () => {
  it('while the fault is present: present tense; after return to normal: past tense, final figures', async () => {
    const expectTitle: Record<FaultBehaviour, [active: RegExp, cleared: RegExp]> = {
      'hvac-zone-overheat': [/overheating/, /overheated .* was above limit/],
      'refrigeration-loss': [/warming —/, /warmed to \d/],
      'chiller-degradation': [/drifting up/, /drifted up/],
      'water-leak': [/continuous extra flow/, /extra flow has stopped/],
      'electrical-overload': [/overloaded — 9\d(\.\d)? % of rating/, /was overloaded — peaked at 9\d(\.\d)? % of rating/],
      'power-loss': [/power lost$/, /power was lost, now restored/],
      'sensor-offline': [/offline — no data/, /was offline — reporting resumed/],
      'fire-alarm': [/ in alarm —/, / was in alarm —/],
      'elevator-entrapment': [/stopped with load — possible entrapment/, /was stopped with load — moving again/],
      'gas-leak': [/gas leak suspected$/, /gas leak suspected, flow back to normal/],
    };
    for (const scenario of SCENARIOS) {
      const sim = started(scenario.id);
      const [active] = evaluate(westlake, T0, sim);
      const [cleared] = evaluate(westlake, T0 + 60_000, stopScenario(sim, scenario.id, T0 + 30_000));
      expect(active.title, scenario.id).toMatch(expectTitle[scenario.behaviour][0]);
      expect(cleared.title, scenario.id).toMatch(expectTitle[scenario.behaviour][1]);
      expect(cleared.impact, scenario.id).not.toBe(active.impact);
      expect(cleared.impact, `${scenario.id}: ${cleared.impact}`).toMatch(/\bwas\b|\bwere\b|\bran\b|\bwarmed\b/);
      expect(cleared.impact, scenario.id).not.toMatch(/\bis off\b|is about to|may be trapped|are outside|is above its safe|is being lost|is not being monitored|may be in danger/);
      expect(cleared.summary, scenario.id).not.toMatch(/\(\d|back online|back at \d/);
    }
  });

  it('power loss: the impact no longer says every circuit "is off" once power is back', () => {
    const sim = started('power-loss');
    expect(evaluate(westlake, T0, sim)[0].impact).toMatch(/Every circuit .* is off/);
    const [cleared] = evaluate(westlake, T0 + 60_000, stopScenario(sim, 'power-loss', T0 + 30_000));
    expect(cleared.impact).toMatch(/Every circuit .* was off for \d+ min/);
    expect(cleared.impact).not.toMatch(/is off/);
  });

  it('elevator: the stuck label reflects that the car moved again', () => {
    const sim = started('elevator-entrapment');
    expect(evaluate(westlake, T0, sim)[0].threshold!.label).toMatch(/^No load change for \d+ min — stuck at 42 %$/);
    const [cleared] = evaluate(westlake, T0 + 60_000, stopScenario(sim, 'elevator-entrapment', T0 + 30_000));
    expect(cleared.threshold).toMatchObject({ kind: 'stuck', value: 42 });
    expect(cleared.threshold!.label).toMatch(/^Load did not change for \d+ min \(42 %\) — the car is moving again$/);
    expect(cleared.evidence.join(' ')).not.toMatch(/never repeats/);
    expect(evaluate(westlake, T0, sim)[0].evidence.join(' ')).not.toMatch(/never repeats/);
  });

  it('sensor offline: "Reporting resumed", never "back online (0)"', () => {
    const sim = started('sensor-offline');
    const [cleared] = evaluate(westlake, T0 + 60_000, stopScenario(sim, 'sensor-offline', T0 + 30_000));
    expect(cleared.summary).toMatch(/stopped reporting for \d+ min\. Reporting resumed\.$/);
    expect(cleared.evidence).toContain('Reporting has resumed.');
    expect(textOf(cleared)).not.toMatch(/back online|\(0\)|inside limits/);
  });

  it('location is not repeated: "Whole Foods Market", not "Whole Foods Market, Whole Foods Market"', () => {
    const [a] = evaluate(westlake, T0, started('refrigeration-loss'));
    expect(a.structureName).toBe(a.floorName);
    expect(a.impact).toContain('(Whole Foods Market)');
    expect(a.impact).not.toMatch(/Whole Foods Market, Whole Foods Market/);
    // …while a floor inside a tower still names both.
    expect(evaluate(westlake, T0, started('water-leak'))[0].impact).toMatch(/Azur, Azur Residences L9|Azur[^,]*, Azur Residences L9/);
  });
});

describe('m5 — long-range telemetry keeps short excursions', () => {
  const sensorId = getScenario('electrical-overload').sensorId; // 150 kW panel, healthy peak < 75 %
  const { sensor } = findSensor(westlake, sensorId);
  const onset = DAY0 + 10 * DAY + 13 * HOUR + 10 * MIN;
  const sim = run('electrical-overload', onset, 'r', onset + 45 * MIN); // a 45-minute overload, 20 days ago
  const from = new Date(DAY0).toISOString();
  const to = new Date(DAY0 + 30 * DAY).toISOString();

  it('instant samples every 6 h miss a 45-minute overload; interval points show it', () => {
    const instants = generateTelemetry(sensorId, sensor.type, from, to, 360, sensor, sim);
    expect(Math.max(...instants.map((p) => p.value))).toBeLessThan(0.8 * 150);

    for (const interval of [30, 60, 120, 360, 720, 1440]) {
      const points = generateTelemetryBuckets(sensorId, sensor.type, from, to, interval, sensor, sim);
      expect(points.length, `${interval} min`).toBe(instants.length * (360 / interval) - (360 / interval - 1));
      const top = points.reduce((a, b) => (b.value > a.value ? b : a));
      expect(top.value, `${interval} min`).toBeGreaterThanOrEqual(0.9 * 150);
      expect(top.max).toBe(top.value);
      const t = new Date(top.timestamp).getTime();
      // …and it is the interval(s) the overload fell in.
      expect(t + interval * MIN).toBeGreaterThan(onset);
      expect(t).toBeLessThan(onset + 45 * MIN);
      // Without the fault no point comes near the limit.
      const healthy = generateTelemetryBuckets(sensorId, sensor.type, from, to, interval, sensor);
      expect(Math.max(...healthy.map((p) => p.max))).toBeLessThanOrEqual(0.75 * 150);
    }
  });

  it('a dip survives as well (power loss) in `min`, and every point carries min ≤ avg ≤ max with value = max', () => {
    const panel = findSensor(westlake, getScenario('power-loss').sensorId).sensor;
    const loss = run('power-loss', onset, 'r', onset + 40 * MIN);
    const points = generateTelemetryBuckets(panel.id, panel.type, from, to, 360, panel, loss);
    expect(Math.min(...points.map((p) => p.min))).toBe(0);
    expect(Math.min(...generateTelemetry(panel.id, panel.type, from, to, 360, panel, loss).map((p) => p.value))).toBeGreaterThan(0); // instants miss it
    for (const p of points) {
      expect(p.min).toBeLessThanOrEqual(p.avg + 1e-9);
      expect(p.avg).toBeLessThanOrEqual(p.max + 1e-9);
      expect(p.value).toBe(p.max);
      expect(p.unit).toBe('kW');
      expect(typeof p.timestamp).toBe('string');
    }
  });

  it('an interval in which the sensor never reported yields no point', () => {
    const fire = findSensor(westlake, getScenario('sensor-offline').sensorId).sensor;
    const off = run('sensor-offline', DAY0 + 6 * HOUR, 'r', DAY0 + 20 * HOUR);
    const points = generateTelemetryBuckets(fire.id, fire.type, new Date(DAY0).toISOString(), new Date(DAY0 + DAY).toISOString(), 360, fire, off);
    expect(points.map((p) => new Date(p.timestamp).getTime() - DAY0)).toEqual([0, 18 * HOUR, 24 * HOUR]);
  });
});

describe('synthetic realism — gas follows local service hours (Seattle, UTC − 8)', () => {
  const local = (hour: number) => DAY0 + ((hour + 8) % 24) * HOUR; // UTC timestamp of a local hour
  const mean = (sample: (ts: number) => number | null, hour: number) => {
    let sum = 0;
    for (let k = 0; k < 12; k++) sum += sample(local(hour) + k * 5 * MIN) as number;
    return sum / 12;
  };

  it('a restaurant line peaks at lunch and dinner service and does not dip at 4 – 6 PM below the afternoon', () => {
    const { sensor } = findSensor(westlake, 'w22-htl-f101-gas-1'); // La Loba
    const sample = createTelemetrySampler(sensor.id, sensor.type, sensor);
    const [night, prep, lunch, afternoon, dinner] = [3, 8, 12, 15, 19].map((h) => mean(sample, h));
    expect(lunch).toBeGreaterThan(prep + 1);
    expect(dinner).toBeGreaterThan(afternoon + 1.5);
    expect(dinner).toBeGreaterThanOrEqual(lunch);
    expect(night).toBeLessThan(1.2);
    expect(mean(sample, 17.5)).toBeGreaterThan(afternoon); // ramping into dinner, not dipping
    expect(mean(sample, 18)).toBeGreaterThan(mean(sample, 15.5));
  });

  it('a boiler plant does not share the kitchen profile: it follows the cold hours', () => {
    const boiler = findSensor(westlake, 'w22-htl-f119-gas-1').sensor;
    expect(boiler.name).toBe('Boiler Plant');
    expect(boiler.type).toBe(SensorType.GAS);
    const sample = createTelemetrySampler(boiler.id, boiler.type, boiler);
    expect(mean(sample, 6)).toBeGreaterThan(mean(sample, 18) + 2);
    expect(mean(sample, 3)).toBeGreaterThan(mean(sample, 13));
    const kitchen = findSensor(westlake, 'w22-htl-f101-gas-1').sensor;
    const k = createTelemetrySampler(kitchen.id, kitchen.type, kitchen);
    expect(mean(k, 19)).toBeGreaterThan(mean(k, 6) + 1.5); // the opposite shape
  });
});

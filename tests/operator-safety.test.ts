/**
 * Spec §2 "Operator safety nets" and the operator-walkthrough fixes:
 * re-raise, act-now vs sign-off counts, latest values, threshold presentation,
 * drift onset, relevant related points / equipment, consistent numbers,
 * stage-appropriate runbooks, simulation history, units.
 */
import { describe, expect, it } from 'vitest';
import type { BuildingConfig } from '@/lib/buildingSchema';
import { formatDuration } from '@/lib/monitoring/content';
import { detectAlerts } from '@/lib/monitoring/engine';
import { baselineAt } from '@/lib/monitoring/rules';
import { getScenario, SCENARIOS, stopScenario } from '@/lib/monitoring/scenarios';
import { buildSeries, WINDOW_SAMPLES } from '@/lib/monitoring/series';
import { RERAISE_ACTOR, RERAISE_AFTER_MS, RERAISE_NOTE } from '@/lib/monitoring/serviceCore';
import type { Alert, ScenarioId, SimulationState } from '@/lib/monitoring/types';
import { SENSOR_UNITS, SensorType } from '@/types';
import { DAY0, evaluate, floorOnly, HOUR, MIN, TIMES_OF_DAY, westlake } from './helpers';
import { harness } from './service-harness';

const T0 = DAY0 + 14 * HOUR + 3 * MIN + 17_000; // an off-grid wall clock
const run = (id: ScenarioId, startedAt: number, runId = `run-${id}`, endedAt?: number): SimulationState => ({
  [id]: { startedAt, runId, ...(endedAt !== undefined ? { endedAt } : {}) },
});
const started = (id: ScenarioId, now = T0) => run(id, now - getScenario(id).backdateMinutes * MIN);
const names = new Map<string, string>();
for (const f of westlake.floors) for (const s of f.sensors) names.set(s.id, s.name);
for (const sys of westlake.systems) for (const n of sys.nodes) names.set(n.id, n.name);
const one = (id: ScenarioId, now = T0, sim = started(id, now)): Alert => {
  const alerts = evaluate(westlake, now, sim);
  expect(alerts).toHaveLength(1);
  return alerts[0];
};

describe('re-raise: a live fault cannot be silenced for long', () => {
  it('resolved while the fault is present → reraiseAt = resolve + 15 min → re-raised by "system" when still present', async () => {
    const h = harness(westlake);
    const sim = started('gas-leak');
    const [alert] = await h.open(sim, T0);
    const resolvedAt = T0 + 2 * MIN;
    const result = await h.act(sim, resolvedAt, alert.id, 'resolve', 'Kitchen says it is fine');
    expect(result.status === 'ok' && result.alert.workflow).toBe('resolved');
    expect(result.status === 'ok' && result.alert.reraiseAt).toBe(new Date(resolvedAt + RERAISE_AFTER_MS).toISOString());
    expect(RERAISE_AFTER_MS).toBe(15 * MIN);

    for (const minutes of [1, 7, 14, 14.99]) {
      const r = await h.alerts(sim, resolvedAt + minutes * MIN);
      expect(r.alerts.map((a) => `${a.workflow} ${a.condition}`), `+${minutes} min`).toEqual(['resolved active']);
      expect(r.alerts[0].reraiseAt).toBe(new Date(resolvedAt + 15 * MIN).toISOString());
      expect(r.summary.open).toBe(0);
      expect(r.sensorStatus[alert.sensorId]).toBe('alert'); // still "in alarm": the fault is present
    }

    const due = await h.alerts(sim, resolvedAt + 15 * MIN);
    expect(due.alerts.map((a) => `${a.id} ${a.workflow} ${a.condition}`)).toEqual([`${alert.id} new active`]);
    const [reraised] = due.alerts;
    expect(reraised.reraiseAt).toBeUndefined();
    expect(reraised.actions.map((a) => `${a.action} ${a.actor}`)).toEqual(['resolve Dana', `reopen ${RERAISE_ACTOR}`]);
    expect(reraised.actions[1].note).toBe(RERAISE_NOTE);
    expect(RERAISE_NOTE).toBe('Re-raised — fault still present');
    expect(due.summary).toMatchObject({ open: 1, unacknowledged: 1, critical: 1, activeCritical: 1 });

    // Exactly one re-raise, however often it is polled afterwards.
    for (let i = 1; i <= 20; i++) await h.alerts(sim, resolvedAt + 15 * MIN + i * 10_000);
    expect(h.store.actions.map((a) => a.action)).toEqual(['resolve', 'reopen']);
    // Resolved again while still present: the clock starts again.
    const again = resolvedAt + 30 * MIN;
    await h.act(sim, again, alert.id, 'resolve', 'really');
    expect((await h.alerts(sim, again + 5 * MIN)).alerts[0].reraiseAt).toBe(new Date(again + 15 * MIN).toISOString());
    expect((await h.alerts(sim, again + 16 * MIN)).alerts[0].workflow).toBe('new');
    expect(h.store.actions.map((a) => `${a.action} ${a.actor}`)).toEqual(['resolve Dana', 'reopen system', 'resolve Dana', 'reopen system']);
  });

  it('applies to every scenario', async () => {
    for (const scenario of SCENARIOS) {
      const h = harness(floorOnly(westlake, scenario.sensorId));
      const sim = started(scenario.id);
      const [alert] = await h.open(sim, T0);
      await h.act(sim, T0 + MIN, alert.id, 'resolve', 'x');
      expect((await h.alerts(sim, T0 + 10 * MIN)).alerts.map((a) => a.workflow), scenario.id).toEqual(['resolved']);
      const after = (await h.alerts(sim, T0 + 17 * MIN)).alerts;
      expect(after.map((a) => `${a.id} ${a.workflow}`), scenario.id).toEqual([`${alert.id} new`]);
      expect(after[0].actions[after[0].actions.length - 1]).toMatchObject({ action: 'reopen', actor: 'system', note: RERAISE_NOTE });
    }
  });

  it('an alert resolved after its fault cleared is never re-raised', async () => {
    const h = harness(westlake);
    const sim = started('power-loss');
    const [alert] = await h.open(sim, T0);
    const stopped = stopScenario(sim, 'power-loss', T0 + MIN);
    await h.alerts(stopped, T0 + 2 * MIN);
    const result = await h.act(stopped, T0 + 3 * MIN, alert.id, 'resolve', 'Breaker reclosed');
    expect(result.status === 'ok' && result.alert.reraiseAt).toBeUndefined();
    for (const minutes of [5, 15, 18, 60, 300]) {
      const r = await h.alerts(stopped, T0 + 3 * MIN + minutes * MIN);
      expect(r.alerts.map((a) => `${a.workflow} ${a.condition}`)).toEqual(['resolved cleared']);
      expect(r.alerts[0].reraiseAt).toBeUndefined();
    }
    expect(h.store.actions.map((a) => a.action)).toEqual(['resolve']);
  });

  it('resolved while present, repaired before the 15 minutes are up → stays resolved', async () => {
    const h = harness(westlake);
    const sim = started('electrical-overload');
    const [alert] = await h.open(sim, T0);
    await h.act(sim, T0 + MIN, alert.id, 'resolve', 'Shedding load now');
    const stopped = stopScenario(sim, 'electrical-overload', T0 + 6 * MIN);
    for (const minutes of [7, 16, 40]) {
      const r = await h.alerts(stopped, T0 + minutes * MIN);
      expect(r.alerts.map((a) => `${a.workflow} ${a.condition}`)).toEqual(['resolved cleared']);
      expect(r.alerts[0].reraiseAt).toBeUndefined();
    }
    expect(h.store.actions.map((a) => a.action)).toEqual(['resolve']);
  });

  it('a manual reopen before the deadline leaves nothing to re-raise', async () => {
    const h = harness(westlake);
    const sim = started('fire-alarm');
    const [alert] = await h.open(sim, T0);
    await h.act(sim, T0 + MIN, alert.id, 'resolve', 'oops');
    const reopened = await h.act(sim, T0 + 2 * MIN, alert.id, 'reopen');
    expect(reopened.status === 'ok' && reopened.alert.workflow).toBe('new');
    expect(reopened.status === 'ok' && reopened.alert.reraiseAt).toBeUndefined();
    const later = await h.alerts(sim, T0 + 30 * MIN);
    expect(later.alerts[0].workflow).toBe('new');
    expect(later.alerts[0].reraiseAt).toBeUndefined();
    expect(h.store.actions.map((a) => `${a.action} ${a.actor}`)).toEqual(['resolve Dana', 'reopen Dana']);
  });
});

describe('summary: "act now" versus "sign off"', () => {
  it('counts open alerts whose fault is present separately from those that only await a resolve', async () => {
    const h = harness(westlake);
    let sim: SimulationState = { ...started('fire-alarm'), ...started('gas-leak'), ...started('water-leak'), ...started('electrical-overload') };
    await h.alerts(sim, T0);
    sim = stopScenario(stopScenario(sim, 'gas-leak', T0 + MIN), 'water-leak', T0 + MIN);
    const r = await h.alerts(sim, T0 + 2 * MIN);
    // Unchanged semantics: every open alert counts by severity.
    expect(r.summary).toMatchObject({ open: 4, critical: 2, warning: 2, unacknowledged: 4 });
    expect(r.summary).toMatchObject({ activeCritical: 1, activeWarning: 1, awaitingResolve: 2 });
    // A sensor is "in alarm" exactly while its fault is present.
    expect(Object.keys(r.sensorStatus).sort()).toEqual([getScenario('electrical-overload').sensorId, getScenario('fire-alarm').sensorId].sort());
    // Resolving the cleared ones empties "awaiting resolve" and leaves the rest alone.
    for (const a of r.alerts.filter((x) => x.condition === 'cleared')) await h.act(sim, T0 + 3 * MIN, a.id, 'resolve', 'ok');
    expect((await h.alerts(sim, T0 + 4 * MIN)).summary).toMatchObject({ open: 2, activeCritical: 1, activeWarning: 1, awaitingResolve: 0 });
  });
});

describe('latestValues', () => {
  it('has the latest reading of every sensor, null for an offline one, equal to the alert\'s current value', async () => {
    const h = harness(westlake);
    const sim: SimulationState = { ...started('sensor-offline'), ...started('hvac-zone-overheat'), ...started('gas-leak') };
    const r = await h.alerts(sim, T0);
    const values = r.latestValues!;
    expect(Object.keys(values)).toHaveLength(510);
    expect(values[getScenario('sensor-offline').sensorId]).toBeNull();
    expect(Object.values(values).filter((v) => v === null)).toHaveLength(1);
    for (const alert of r.alerts) expect(values[alert.sensorId]).toBe(alert.currentValue);
    expect(values[getScenario('hvac-zone-overheat').sensorId]).toBe(90);
    for (const v of Object.values(values)) expect(v === null || Number.isFinite(v)).toBe(true);
    // Healthy building, no cookie: nothing is null.
    const healthy = (await h.alerts({}, T0)).latestValues!;
    expect(Object.values(healthy).every((v) => typeof v === 'number')).toBe(true);
  });
});

describe('threshold presentation', () => {
  it('water leak (warning): compared with the same time yesterday — kind "baseline", expected = baseline now, value = alarm level now', () => {
    const a = one('water-leak');
    expect(a.threshold!.kind).toBe('baseline');
    expect(a.threshold!.direction).toBe('above');
    expect(a.threshold!.value).toBeCloseTo(a.threshold!.expected! + 3, 5);
    expect(a.currentValue! - a.threshold!.expected!).toBeGreaterThan(4.3); // + 6 GPM leak, ± 0.8 noise both ways
    expect(a.currentValue! - a.threshold!.expected!).toBeLessThan(7.7);
    expect(a.threshold!.label).toContain('GPM');
  });

  it('gas above baseline (warning stage): kind "baseline"; gas at the top of its rating (critical): a fixed limit', () => {
    const critical = one('gas-leak');
    expect(critical.threshold).toMatchObject({ value: 7.6, direction: 'above' });
    expect(critical.threshold!.kind ?? 'limit').toBe('limit');

    const sensorId = getScenario('gas-leak').sensorId;
    const building = floorOnly(westlake, sensorId);
    const night = DAY0 + 3 * HOUR;
    const series = buildSeries(building, night);
    const v = series.values.get(sensorId)!;
    for (let i = WINDOW_SAMPLES - 8; i < WINDOW_SAMPLES; i++) v[i] = baselineAt(v, i) + 2.5;
    const [warning] = detectAlerts(building, series);
    expect(warning.severity).toBe('warning');
    expect(warning.threshold!.kind).toBe('baseline');
    expect(warning.threshold!.value).toBeCloseTo(warning.threshold!.expected! + 2, 5);
    expect(warning.currentValue).toBeCloseTo(warning.threshold!.expected! + 2.5, 1);
  });

  it('elevator stopped with load: kind "stuck", no talk of a level being crossed', () => {
    const a = one('elevator-entrapment');
    expect(a.threshold!.kind).toBe('stuck');
    expect(a.threshold!.value).toBe(42);
    expect(a.threshold!.label).toMatch(/^No load change for \d/);
    expect(a.threshold!.label).not.toMatch(/above|below|limit|alarm/i);
  });

  it('power loss: a fixed dead-panel limit, with the normal load as "expected"', () => {
    const a = one('power-loss');
    expect(a.threshold).toMatchObject({ kind: 'limit', value: 0.8, direction: 'below' });
    expect(a.threshold!.expected).toBeGreaterThanOrEqual(4); // ≥ 10 % of the 40 kW panel
  });

  it('every other limit is kind "limit" (or unset)', () => {
    for (const id of ['hvac-zone-overheat', 'refrigeration-loss', 'chiller-degradation', 'electrical-overload', 'fire-alarm'] as const) {
      expect(one(id).threshold!.kind ?? 'limit', id).toBe('limit');
    }
    expect(one('sensor-offline').threshold).toBeUndefined();
  });
});

describe('onsetAt: when a drift visibly began', () => {
  it('chiller: within half an hour of the true onset, hours before the rule fired; stable while the alert lives', async () => {
    const onset = T0 - 480 * MIN;
    const sim = run('chiller-degradation', onset);
    const a = one('chiller-degradation', T0, sim);
    const visible = new Date(a.onsetAt!).getTime();
    expect(visible).toBeGreaterThanOrEqual(onset);
    expect(visible).toBeLessThanOrEqual(onset + 30 * MIN);
    expect(new Date(a.startedAt).getTime() - visible).toBeGreaterThan(2 * HOUR);

    const h = harness(floorOnly(westlake, a.sensorId));
    const first = (await h.alerts(sim, T0)).alerts[0].onsetAt;
    expect(first).toBe(a.onsetAt);
    for (const hours of [1, 6, 30, 50, 70]) {
      expect((await h.alerts(sim, T0 + hours * HOUR)).alerts[0].onsetAt, `+${hours} h`).toBe(first);
    }
  });

  it('refrigeration: the first sample of the rise, at or before the alert\'s start — in the predicted stage and after', () => {
    const onset = DAY0 + 9 * HOUR;
    const sim = run('refrigeration-loss', onset);
    for (const minutes of [20, 30, 80, 300]) {
      const [a] = evaluate(westlake, onset + minutes * MIN, sim);
      const visible = new Date(a.onsetAt!).getTime();
      expect(visible, `+${minutes} min`).toBeGreaterThanOrEqual(onset);
      expect(visible).toBeLessThanOrEqual(onset + 10 * MIN);
      expect(visible).toBeLessThanOrEqual(new Date(a.startedAt).getTime());
    }
  });

  it('is not set for faults that are not drifts', () => {
    for (const s of SCENARIOS) {
      if (s.id === 'chiller-degradation' || s.id === 'refrigeration-loss') continue;
      expect(one(s.id).onsetAt, s.id).toBeUndefined();
    }
  });
});

describe('related points and upstream equipment are relevant', () => {
  const related = (id: ScenarioId) => {
    const a = one(id);
    return { points: a.relatedSensorIds.map((x) => names.get(x)!), equipment: a.relatedNodeIds.map((x) => names.get(x)!) };
  };

  it('ballroom: its own air handler and the rooms around it — not the residences loop or the guest-floor riser', () => {
    const r = related('hvac-zone-overheat');
    expect(r.equipment).toEqual(['AHU-2 Rainier Ballroom']);
    expect(r.points).toEqual(['Meeting Rooms East', 'Meeting Rooms West', 'Pre-Function Gallery', 'Event Level Panel']);
  });

  it('walk-in freezer: the racks, the other frozen case and the low-temp rack — not Rack A (medium temp) or the sales-floor AHUs', () => {
    const r = related('refrigeration-loss');
    expect(r.equipment).toEqual(['Refrigeration Racks A/B']);
    expect(r.points).toEqual(['Frozen Foods Case Line-Up', 'Refrigeration Rack B (low temp)']);
  });

  it('chilled water: the chiller plant and towers, and the plant\'s own points — no residential corridors', () => {
    const r = related('chiller-degradation');
    expect(r.equipment).toEqual(['Chiller Plant CH-1/2', 'Cooling Towers CT-1/2']);
    expect(r.points).toEqual(['Condenser Water Return', 'Chiller Plant Panel', 'Cooling Tower Make-Up']);
  });

  // Round 4: the riser was misleading on its own; shown with what feeds it, in upstream order, it is the answer.
  it('Azur L9 water: the riser that feeds it, then the booster pump and the header — in upstream order', () => {
    const r = related('water-leak');
    expect(r.equipment).toEqual(['Azur Riser — Level 6', 'Azur Booster Pump', 'Domestic Water Header']);
    expect(r.points).toEqual(['Azur L8 Domestic Water', 'Azur L10 Domestic Water', 'Azur Domestic Water Meter']);
  });

  it('sprinkler flow: the fire pump only — no domestic riser or booster', () => {
    const r = related('fire-alarm');
    expect(r.equipment).toEqual(['Fire Pump']);
    expect(r.points).toEqual(['Arte L7 Corridor Smoke Detection', 'Arte L6 Sprinkler Flow', 'Arte L8 Sprinkler Flow', 'Arte Fire Alarm Control Panel']);
  });

  it('CO / NO₂ loop: the exhaust fans it controls (not the fire pump or backflow preventers); the other fire points of the garage', () => {
    const r = related('sensor-offline');
    expect(r.equipment).toEqual(['Garage Exhaust Fans']);
    expect(r.points).toEqual(['P2 Sprinkler Flow — North', 'P2 Sprinkler Flow — South', 'P1 CO / NO₂ Detection Loop']);
  });

  it('panels: what feeds them, toward the service entrance', () => {
    expect(related('electrical-overload')).toEqual({
      points: ['FedEx Office Tenant Meter', 'Arte House Panel'],
      equipment: ['Arte Main Distribution', 'Main Switchgear Room', 'Seattle City Light Service Vault'],
    });
    expect(related('power-loss')).toEqual({
      points: ['Azur Retail Panel', 'Live/Work Lofts Panel'],
      equipment: ['Azur Main Distribution', 'Main Switchgear Room', 'Seattle City Light Service Vault'],
    });
  });

  it('elevator: the hotel switchboard only', () => {
    const elevator = related('elevator-entrapment');
    expect(elevator.points.slice(0, 2)).toEqual(['Hotel Elevator H1 Load', 'Hotel Elevator H3 Load']);
    expect(elevator.equipment).toEqual(['Hotel Main Switchboard']);
  });

  it('gas line: the meter room and the service that feed it — never the downstream kitchen terminal', () => {
    const gas = related('gas-leak');
    expect(gas.equipment).toEqual(['Gas Meter Room', 'PSE Gas Service (9th Ave)']);
    expect(one('gas-leak').relatedNodeIds[0]).toBe('w22-gas-meter');
    expect(gas.equipment).not.toContain('La Loba Kitchen');
    expect(gas.points).toEqual(['Drift Fireplace', 'La Loba Kitchen', 'La Loba Kitchen Panel', 'La Loba Hood Suppression']);
    expect(one('sensor-offline').relatedNodeIds).toEqual(['w22-hvac-gar-ef']);
  });

  it('for every sensor of the building: at most four points, never another structure; equipment is upstream, in order, never a downstream end use', () => {
    const structureOfSensor = new Map<string, string | undefined>();
    for (const f of westlake.floors) for (const s of f.sensors) structureOfSensor.set(s.id, f.structureId);
    const structureOfFloor = new Map(westlake.floors.map((f) => [f.number, f.structureId]));
    const nodes = new Map(westlake.systems.flatMap((s) => s.nodes).map((n) => [n.id, n]));
    const feeds = new Set(westlake.systems.flatMap((s) => s.pipes).map((p) => `${p.fromNode}>${p.toNode}`));
    // Every sensor offline at once is the quickest way to get an alert for each of them.
    const series = buildSeries(westlake, T0);
    for (const v of series.values.values()) v.fill(NaN, WINDOW_SAMPLES - 4);
    series.live = undefined;
    const alerts = detectAlerts(westlake, series);
    expect(alerts).toHaveLength(510);
    for (const a of alerts) {
      expect(a.relatedSensorIds.length).toBeLessThanOrEqual(4);
      expect(new Set(a.relatedSensorIds).size).toBe(a.relatedSensorIds.length);
      expect(a.relatedSensorIds).not.toContain(a.sensorId);
      for (const id of a.relatedSensorIds) expect(structureOfSensor.get(id), `${a.sensorName} → ${names.get(id)}`).toBe(a.structureId);
      expect(a.relatedNodeIds.length).toBeLessThanOrEqual(3);
      expect(new Set(a.relatedNodeIds).size).toBe(a.relatedNodeIds.length);
      const listed = a.relatedNodeIds.map((id) => nodes.get(id)!);
      const label = `${a.sensorName} → ${listed.map((n) => n.name).join(' → ')}`;
      if (a.sensorType === SensorType.FIRE) {
        for (const n of listed) expect(/Fire Pump|Exhaust/.test(n.name), label).toBe(true);
        expect(listed.length).toBeLessThanOrEqual(1);
      } else if (a.sensorType === SensorType.HVAC) {
        for (const n of listed) expect(structureOfFloor.get(n.floor), label).toBe(a.structureId);
      } else if (a.sensorType !== SensorType.ELEVATOR) {
        // Each listed node is upstream of the one before it (directly, or past an end use that is not listed).
        const upstreamOf = (id: string) => {
          const out = new Set<string>();
          for (let cursor: string | undefined = id, hop = 0; cursor && hop < 10; hop++) {
            cursor = [...feeds].find((f) => f.endsWith(`>${cursor}`))?.split('>')[0];
            if (cursor) out.add(cursor);
          }
          return out;
        };
        for (let i = 1; i < listed.length; i++) expect(upstreamOf(listed[i - 1].id).has(listed[i].id), label).toBe(true);
        // Gas and water never start at an end use.
        if (a.sensorType === SensorType.GAS || a.sensorType === SensorType.WATER) {
          for (const n of listed) expect(n.nodeType, label).not.toBe('terminal');
        }
      }
    }
  });

  it('runbooks only point at related points / equipment that are listed, and name the equipment', () => {
    for (const s of SCENARIOS) {
      const a = one(s.id);
      const text = a.runbook.map((x) => x.text).join('\n');
      if (a.relatedSensorIds.length === 0) expect(text, s.id).not.toMatch(/see related points/);
      if (a.relatedNodeIds.length === 0) expect(text, s.id).not.toMatch(/upstream equipment|related equipment/);
      expect(text, s.id).not.toMatch(/see related equipment/);
    }
    expect(one('gas-leak').runbook.map((x) => x.text).join(' ')).toContain('at Gas Meter Room (listed under upstream equipment)');
    expect(one('sensor-offline').runbook.map((x) => x.text).join(' ')).toContain('run Garage Exhaust Fans (listed under upstream equipment) in manual');
    expect(one('elevator-entrapment').runbook.map((x) => x.text).join(' ')).not.toMatch(/switchboard|equipment/i);
  });
});

describe('consistent numbers: one latest sample and one "now" per alert', () => {
  for (const [label, offset] of TIMES_OF_DAY) {
    it(`at ${label} + 3 min 17 s`, () => {
      const now = DAY0 + offset + 3 * MIN + 17_000;
      for (const scenario of SCENARIOS) {
        const a = one(scenario.id, now);
        const text = [a.title, a.summary, ...a.evidence, a.threshold?.label ?? ''].join(' | ');
        const elapsed = formatDuration(now - new Date(a.startedAt).getTime());
        // The one duration an alert states is the time since it started, as of this evaluation.
        if (!['refrigeration-loss', 'chiller-degradation', 'gas-leak'].includes(scenario.id)) {
          expect(a.summary, `${scenario.id}: ${a.summary}`).toContain(elapsed);
        }
        // No other "for <duration>" contradicts it (rule descriptions quote fixed rule times).
        const stated = [...text.matchAll(/\bfor ((?:\d+ h(?: \d+ min)?)|(?:\d+ min))/g)].map((m) => m[1]);
        const ruleTimes = new Set(['10 min', '15 min', '20 min', '30 min', '60 min']);
        for (const d of stated) expect(d === elapsed || ruleTimes.has(d), `${scenario.id}: "${d}" vs ${elapsed} in: ${text}`).toBe(true);
        // "Latest" is the current value; a peak is never below it.
        const fmt = (v: number) => (Number.isInteger(Math.round(v * 10) / 10) ? String(Math.round(v * 10) / 10) : (Math.round(v * 10) / 10).toFixed(1));
        for (const m of text.matchAll(/[Ll]atest(?: reading)? (-?\d+(?:\.\d+)?)/g)) expect(m[1], `${scenario.id}: ${text}`).toBe(fmt(a.currentValue!));
        for (const m of text.matchAll(/[Pp]eak (-?\d+(?:\.\d+)?)/g)) expect(Number(m[1]), `${scenario.id}: ${text}`).toBeGreaterThanOrEqual(Number(fmt(a.currentValue!)));
        // The prediction label is the breach time minus now, nothing else.
        if (a.prediction) {
          const ahead = new Date(a.prediction.breachAt).getTime() - now;
          expect(a.prediction.label).toBe(`Projected to exceed ${a.prediction.threshold} ${a.unit} in ${formatDuration(ahead)}`);
          expect(a.summary).toContain(formatDuration(ahead));
        }
      }
    });
  }

  it('offline: the duration in the summary and in the evidence is the same', () => {
    const a = one('sensor-offline');
    const elapsed = formatDuration(T0 - new Date(a.startedAt).getTime());
    expect(a.summary).toContain(`for ${elapsed}`);
    expect(a.evidence[0]).toContain(`for ${elapsed}`);
  });
});

describe('runbooks follow the stage of the fault', () => {
  const at = (id: ScenarioId, minutes: number) => {
    const onset = DAY0 + 9 * HOUR;
    const [a] = evaluate(westlake, onset + minutes * MIN, run(id, onset));
    return a;
  };
  const text = (a: Alert) => a.runbook.map((s) => s.text).join('\n');

  it('refrigeration: "time left to the limit" only while predicted; once above the limit, how long and the product-safety action', () => {
    const predicted = at('refrigeration-loss', 30);
    expect(predicted.severity).toBe('warning');
    expect(text(predicted)).toMatch(/time left to the limit/);
    expect(text(predicted)).not.toMatch(/has been above/);
    const breached = at('refrigeration-loss', 90);
    expect(breached.severity).toBe('critical');
    expect(text(breached)).not.toMatch(/time left to the limit|will be reached/);
    expect(text(breached)).toMatch(/how long it has been above the limit/);
    expect(text(breached)).toMatch(/on hold/);
    // Step ids are stable across stages, so ticks survive the escalation.
    expect(breached.runbook.map((s) => s.id)).toEqual(predicted.runbook.map((s) => s.id));
  });

  it('chiller: plan the repair while drifting; shed load and call the emergency line once above the limit', () => {
    const drifting = at('chiller-degradation', 480);
    expect(text(drifting)).toMatch(/before the projected breach time/);
    const breached = at('chiller-degradation', 14 * 60);
    expect(breached.severity).toBe('critical');
    expect(text(breached)).not.toMatch(/projected breach time/);
    expect(text(breached)).toMatch(/shed cooling load/);
    expect(text(breached)).toMatch(/emergency line/);
  });

  it('offline fire point: a fire watch is conditional at first, mandatory once silent for an hour', () => {
    expect(text(at('sensor-offline', 30))).toMatch(/If the device or loop really is out of service/);
    const critical = at('sensor-offline', 90);
    expect(critical.severity).toBe('critical');
    expect(text(critical)).toMatch(/silent for over an hour[^.]*\. Start a fire watch/);
  });

  it('runbook text carries no running numbers (it must not change from poll to poll)', () => {
    for (const s of SCENARIOS) {
      const a = text(one(s.id, T0));
      const b = text(one(s.id, T0 + 4 * MIN, started(s.id, T0)));
      expect(b, s.id).toBe(a);
    }
  });

  it('fire and gas put life safety first', () => {
    expect(one('fire-alarm').runbook[0].text).toMatch(/^Life safety first/);
    expect(one('gas-leak').runbook[0].text).toMatch(/^Life safety first/);
  });
});

describe('simulation history (dt_sim_hist)', () => {
  it('after a reset, resolved alerts of earlier runs stay in history; unresolved ones are dropped with their run', async () => {
    const h = harness(westlake);
    const sim: SimulationState = { ...started('fire-alarm'), ...started('water-leak'), ...started('power-loss') };
    const open = await h.open(sim, T0);
    expect(open).toHaveLength(3);
    const fire = open.find((a) => a.faultType === 'fire-alarm')!;
    const leak = open.find((a) => a.faultType === 'water-leak')!;
    // Fire: repaired and resolved. Leak: acknowledged only. Power loss: untouched.
    const stopped = stopScenario(sim, 'fire-alarm', T0 + MIN);
    await h.alerts(stopped, T0 + 2 * MIN);
    await h.act(stopped, T0 + 3 * MIN, fire.id, 'resolve', 'Drain valve left open');
    await h.act(stopped, T0 + 3 * MIN, leak.id, 'acknowledge');

    const history = ['run-fire-alarm', 'run-water-leak', 'run-power-loss'];
    // Reset: empty simulation, the run ids move to the history cookie.
    const afterReset = (await h.service.getAlerts('2200-westlake', {}, T0 + 5 * MIN, history))!.response;
    expect(afterReset.summary.open).toBe(0);
    // A history alert is listed under an id of its own: <id>~<run id>.
    expect(afterReset.alerts.map((a) => `${a.id} ${a.workflow}`)).toEqual([`${fire.id}~run-fire-alarm resolved`]);
    expect(afterReset.alerts[0].actions.map((a) => a.note)).toEqual(['Drain valve left open']);
    expect(afterReset.sensorStatus).toEqual({});
    // Without the history cookie nothing of the old runs is visible at all.
    expect((await h.alerts({}, T0 + 5 * MIN)).alerts).toEqual([]);
    // Another browser's history does not show them either.
    expect((await h.service.getAlerts('2200-westlake', {}, T0 + 5 * MIN, ['someone-else']))!.response.alerts).toEqual([]);
  });

  it('restarting a scenario: the new run is a fresh alert, the earlier run\'s resolved alert stays in Resolved', async () => {
    const h = harness(westlake);
    const first = started('gas-leak');
    const [old] = await h.open(first, T0);
    await h.act(stopScenario(first, 'gas-leak', T0 + MIN), T0 + 2 * MIN, old.id, 'resolve', 'Fitter replaced the valve');
    const restartAt = T0 + HOUR;
    const second = run('gas-leak', restartAt - 20 * MIN, 'run-second');
    const r = (await h.service.getAlerts('2200-westlake', second, restartAt, ['run-gas-leak']))!.response;
    expect(r.alerts.map((a) => `${a.workflow} ${a.condition}`)).toEqual(['new active', 'resolved cleared']);
    expect(r.alerts[0].id).not.toBe(old.id);
    expect(r.alerts[1].id).toBe(`${old.id}~run-gas-leak`);
    expect(r.summary.open).toBe(1);
  });

  it('history is read-only apart from notes; a history alert is never re-raised', async () => {
    const h = harness(westlake);
    const sim = started('elevator-entrapment');
    const [alert] = await h.open(sim, T0);
    await h.act(sim, T0 + MIN, alert.id, 'resolve', 'resolved while still stuck');
    const history = ['run-elevator-entrapment'];
    const get = async (t: number) => {
      h.state.now = t;
      return (await h.service.getAlerts('2200-westlake', {}, t, history))!.response;
    };
    for (const minutes of [5, 16, 60]) {
      const r = await get(T0 + minutes * MIN);
      expect(r.alerts.map((a) => `${a.workflow} ${a.condition}`)).toEqual(['resolved cleared']);
      expect(r.alerts[0].reraiseAt).toBeUndefined();
    }
    const listed = (await get(T0 + 90 * MIN)).alerts[0].id;
    expect(listed).toBe(`${alert.id}~run-elevator-entrapment`);
    const reopen = await h.service.applyAction({ buildingId: '2200-westlake', alertId: listed, action: 'reopen', actor: 'Dana' }, {}, T0 + 2 * HOUR, history);
    expect(reopen.status).toBe('not-recordable');
    const note = await h.service.applyAction({ buildingId: '2200-westlake', alertId: listed, action: 'note', actor: 'Dana', note: 'for the record' }, {}, T0 + 2 * HOUR, history);
    expect(note.status).toBe('ok');
    expect((await get(T0 + 3 * HOUR)).alerts[0].actions.map((a) => a.action)).toEqual(['resolve', 'note']);
  });
});

describe('units', () => {
  it('gas flow is a rate: therms/h', () => {
    expect(SENSOR_UNITS[SensorType.GAS]).toBe('therms/h');
  });

  it('alert text uses the sensor\'s own unit, never a hard-coded one', () => {
    const building: BuildingConfig = {
      id: 'units', name: 'Units', address: '', type: 'commercial', createdAt: '2026-01-01T00:00:00Z', updatedAt: '2026-01-01T00:00:00Z',
      defaultView: { cameraPosition: [0, 0, 0], cameraTarget: [0, 0, 0] },
      floors: [{
        id: 'f', number: 1, name: 'L1', type: 'commercial', height: 12, outline: [[0, 0], [1, 0], [1, 1]], sqft: 1,
        sensors: [
          { id: 'gas', name: 'Gas Line', type: SensorType.GAS, position: { x: 0, y: 0, z: 0 }, unit: 'm³/h', min: 0, max: 8, status: 'normal' },
          { id: 'water', name: 'Water', type: SensorType.WATER, position: { x: 0, y: 0, z: 0 }, unit: 'L/s', min: 0, max: 30, status: 'normal' },
        ],
      }],
      systems: [],
    };
    for (const [id, write] of [
      ['gas', () => 8],
      ['gas', (v: Float64Array, i: number) => Math.min(7.5, baselineAt(v, i) + 2.5)],
      ['water', (v: Float64Array, i: number) => baselineAt(v, i) + 4],
    ] as Array<[string, (v: Float64Array, i: number) => number]>) {
      const series = buildSeries(building, DAY0 + 3 * HOUR);
      const v = series.values.get(id)!;
      for (let i = WINDOW_SAMPLES - 14; i < WINDOW_SAMPLES; i++) v[i] = write(v, i);
      const [a] = detectAlerts(building, series);
      const text = [a.title, a.summary, ...a.evidence, a.threshold!.label, a.impact, ...a.runbook.map((s) => s.text)].join(' | ');
      expect(text).toContain(id === 'gas' ? 'm³/h' : 'L/s');
      expect(text, text).not.toMatch(/therm|GPM/i);
    }
  });
});

/**
 * Spec §2 "Alert registry (durability)" — service level, on an in-memory store.
 * Identity is continuous, faults do not become their own baseline, open alerts
 * never expire, simulated faults stay private, storage is bounded, and the API
 * degrades to live detection when the registry is unavailable.
 */
import { describe, expect, it } from 'vitest';
import { AlertActionSchema } from '@/lib/monitoring/actionSchema';
import { getScenario, SCENARIOS, startScenario, stopScenario } from '@/lib/monitoring/scenarios';
import { DEGRADED_MESSAGE } from '@/lib/monitoring/serviceCore';
import { MAX_ACTIONS_PER_ALERT, SIMULATED_RETENTION_MS } from '@/lib/monitoring/store';
import type { ScenarioId, SimulationState } from '@/lib/monitoring/types';
import { DAY, DAY0, floorOnly, HOUR, MIN, westlake } from './helpers';
import { harness } from './service-harness';

const T0 = DAY0 + 9 * HOUR + 30 * MIN;
const run = (id: ScenarioId, startedAt: number, runId = 'run-a', endedAt?: number): SimulationState => ({
  [id]: { startedAt, runId, ...(endedAt !== undefined ? { endedAt } : {}) },
});
const small = (id: ScenarioId) => floorOnly(westlake, getScenario(id).sensorId);

describe('long-running faults: one alert, same id, still active, acknowledgement retained', () => {
  for (const scenario of SCENARIOS) {
    for (const polling of ['every 30 min', 'only at 25 h, 49 h and 72 h'] as const) {
      it(`${scenario.id} running 72 h (polled ${polling})`, async () => {
        const h = harness(small(scenario.id));
        const sim = run(scenario.id, T0);
        const firstSeen = T0 + scenario.backdateMinutes * MIN;
        const [first] = await h.open(sim, firstSeen);
        expect(first.faultType).toBe(scenario.faultType);
        expect((await h.act(sim, firstSeen + MIN, first.id, 'acknowledge')).status).toBe('ok');

        const checkpoints = [25 * HOUR, 49 * HOUR, 72 * HOUR];
        const times = polling === 'every 30 min'
          ? Array.from({ length: (72 * HOUR - scenario.backdateMinutes * MIN) / (30 * MIN) }, (_, k) => firstSeen + (k + 1) * 30 * MIN)
          : [];
        for (const t of [...times, ...checkpoints.map((c) => T0 + c)].sort((a, b) => a - b)) {
          const alerts = await h.alerts(sim, t);
          const label = `${scenario.id} at +${((t - T0) / HOUR).toFixed(1)} h`;
          expect(alerts.alerts.map((a) => a.id), label).toEqual([first.id]);
          const [alert] = alerts.alerts;
          expect(alert.condition, label).toBe('active');
          expect(alert.workflow, label).toBe('acknowledged');
          expect(alert.startedAt, label).toBe(first.startedAt);
          expect(alert.detectedAt, label).toBe(first.detectedAt);
          expect(alert.clearedAt, label).toBeUndefined();
          expect(alert.actions.map((a) => a.action), label).toEqual(['acknowledge']);
          // Severity never drops while the fault persists.
          if (first.severity === 'critical') expect(alert.severity, label).toBe('critical');
          expect(alerts.summary.open).toBe(1);
        }

        // Repaired after three days: cleared at once, and it stays the same alert.
        const repairedAt = T0 + 72 * HOUR + 7 * MIN;
        const stopped = stopScenario(sim, scenario.id, repairedAt);
        const [cleared] = (await h.alerts(stopped, repairedAt + 2_000)).alerts;
        expect(cleared.id).toBe(first.id);
        expect(cleared.condition).toBe('cleared');
        // The day after, nothing new is raised by comparing with the fault.
        for (let t = repairedAt + HOUR; t <= repairedAt + 30 * HOUR; t += HOUR) {
          const alerts = (await h.alerts(stopped, t)).alerts;
          expect(alerts.map((a) => `${a.id} ${a.condition}`), `echo check +${(t - repairedAt) / HOUR} h`).toEqual([`${first.id} cleared`]);
          expect(alerts[0].clearedAt).toBe(cleared.clearedAt);
        }
      });
    }
  }
});

describe('faults do not become their own baseline', () => {
  it('reviewer repro: a water leak that started 25 h ago is still the same active leak, not a new id every 5 minutes', async () => {
    const h = harness(small('water-leak'));
    const sim = run('water-leak', T0);
    const [first] = await h.open(sim, T0 + 90 * MIN);
    const ids = new Set<string>();
    for (let t = T0 + 24 * HOUR + 30 * MIN; t <= T0 + 26 * HOUR; t += 5 * MIN) {
      const alerts = (await h.alerts(sim, t)).alerts;
      alerts.forEach((a) => ids.add(a.id));
      expect(alerts.map((a) => a.condition)).toEqual(['active']);
    }
    expect([...ids]).toEqual([first.id]);
  });

  it('reviewer repro: power loss at 30 h does not read "returned to normal"', async () => {
    const h = harness(small('power-loss'));
    const sim = run('power-loss', T0);
    const [first] = await h.open(sim, T0 + 20 * MIN);
    const [later] = (await h.alerts(sim, T0 + 30 * HOUR)).alerts;
    expect(later.id).toBe(first.id);
    expect(later.condition).toBe('active');
    expect(later.currentValue).toBe(0);
  });

  it('reviewer repro: overload and fire alarm running 49 h keep startedAt and id (no drift with the window)', async () => {
    for (const id of ['electrical-overload', 'fire-alarm'] as const) {
      const h = harness(small(id));
      const sim = run(id, T0);
      const [first] = await h.open(sim, T0 + HOUR);
      for (const t of [T0 + 49 * HOUR, T0 + 49 * HOUR + 5 * MIN, T0 + 49 * HOUR + 10 * MIN, T0 + 60 * HOUR]) {
        const [alert] = (await h.alerts(sim, t)).alerts;
        expect(alert.id).toBe(first.id);
        expect(alert.startedAt).toBe(first.startedAt);
      }
    }
  });

  it('reviewer repro (scope bypass): a run that ended 24 h ago raises no echo alarm, and nothing can be written to the shared scope', async () => {
    for (const offset of [0, 3 * HOUR, 8 * HOUR, 13 * HOUR, 20 * HOUR]) {
      const now = T0 + offset;
      const h = harness(westlake);
      const crafted: SimulationState = { 'elevator-entrapment': { startedAt: now - 47 * HOUR, endedAt: now - 24 * HOUR } };
      for (const t of [now, now + 20 * MIN, now + 2 * HOUR]) {
        expect((await h.alerts(crafted, t)).alerts, `at +${offset / HOUR} h`).toEqual([]);
      }
      // Other visitors (no cookie) see nothing either, whatever was attempted.
      const phantom = `elevator-fault:w22-htl-f101-elev-2:${new Date(now - HOUR).toISOString()}`;
      expect((await h.act(crafted, now, phantom, 'note', 'phantom')).status).toBe('alert-not-found');
      expect((await h.alerts({}, now)).alerts).toEqual([]);
      expect([...h.store.records.values()].filter((r) => r.scope === '')).toEqual([]);
      expect(h.store.actions.filter((a) => a.scope === '')).toEqual([]);
    }
  });

  it('whatever a crafted cookie makes a simulated sensor do, the alert and its actions are scoped to that run', async () => {
    const h = harness(westlake);
    // Runs in odd shapes: long finished, far in the past, and still going.
    const shapes: SimulationState[] = [
      { 'elevator-entrapment': { startedAt: T0 - 30 * HOUR, endedAt: T0 - 2 * HOUR } },
      { 'power-loss': { startedAt: T0 - 40 * HOUR, endedAt: T0 - 10 * HOUR, runId: 'crafted' } },
      { 'water-leak': { startedAt: T0 - 100 * HOUR } },
      { 'gas-leak': { startedAt: T0 - 26 * HOUR, endedAt: T0 - 25 * HOUR } },
    ];
    for (const sim of shapes) {
      const alerts = (await h.alerts(sim, T0)).alerts;
      for (const alert of alerts) {
        const result = await h.act(sim, T0, alert.id, 'note', 'mine');
        expect(result.status).toBe('ok');
      }
      expect((await h.alerts({}, T0)).alerts, JSON.stringify(sim)).toEqual([]);
    }
    expect([...h.store.records.values()].filter((r) => r.scope === '')).toEqual([]);
    expect(h.store.actions.filter((a) => a.scope === '')).toEqual([]);
  });
});

describe('a simulated fault first seen long after it began (restored session, hand-written cookie)', () => {
  // The reviewer's reproductions used a fresh cookie whose run started 25 – 49 h ago: nothing was ever
  // recorded while the fault developed. The pre-fault pattern of a scenario run can be reconstructed.
  const cases: Array<[ScenarioId, number, string]> = [
    ['water-leak', 25, 'warning'],
    ['water-leak', 47, 'warning'],
    ['power-loss', 30, 'critical'],
    ['gas-leak', 40, 'critical'],
    ['elevator-entrapment', 26, 'critical'],
    ['chiller-degradation', 30, 'critical'],
    ['refrigeration-loss', 36, 'critical'],
  ];
  for (const [id, hours, severity] of cases) {
    it(`${id} started ${hours} h ago: one active ${severity} alert with its true start, stable from the first request on`, async () => {
      const h = harness(westlake);
      const sim = run(id, T0);
      const now = T0 + hours * HOUR + 2 * MIN;
      const first = (await h.alerts(sim, now)).alerts;
      expect(first.map((a) => `${a.faultType} ${a.severity} ${a.condition}`)).toEqual([`${getScenario(id).faultType} ${severity} active`]);
      // The whole episode is inside the 48 h window, so its start is known exactly (within the rule's lead-in).
      const started = new Date(first[0].startedAt).getTime();
      expect(started).toBeGreaterThanOrEqual(T0);
      expect(started).toBeLessThanOrEqual(T0 + 6 * HOUR);
      for (const dt of [1_000, 5 * MIN, 10 * MIN, 2 * HOUR, 30 * HOUR]) {
        const again = (await h.alerts(sim, now + dt)).alerts;
        expect(again.map((a) => `${a.id} ${a.condition}`), `+${dt / 1000} s`).toEqual([`${first[0].id} active`]);
      }
    });
  }

  it('a run that began before the window: the alert is active, and its identity is fixed from the first request', async () => {
    for (const id of ['electrical-overload', 'fire-alarm', 'water-leak', 'power-loss'] as const) {
      const h = harness(small(id));
      const sim = run(id, T0);
      const now = T0 + 49 * HOUR;
      const [first] = (await h.alerts(sim, now)).alerts;
      expect(first.condition, id).toBe('active');
      for (const dt of [5 * MIN, 10 * MIN, 3 * HOUR, 40 * HOUR]) {
        expect((await h.alerts(sim, now + dt)).alerts.map((a) => `${a.id} ${a.condition}`), id).toEqual([`${first.id} active`]);
      }
    }
  });
});

describe('open alerts never expire', () => {
  it('reviewer repro: a fire alarm that cleared 25.5 h ago and was never acknowledged is still listed', async () => {
    const h = harness(westlake);
    const sim = startScenario({}, 'fire-alarm', T0);
    const [first] = await h.open(sim, T0);
    const stopped = stopScenario(sim, 'fire-alarm', T0 + 5 * MIN);
    await h.alerts(stopped, T0 + 6 * MIN);
    const later = await h.alerts(stopped, T0 + 5 * MIN + 25.5 * HOUR);
    expect(later.alerts.map((a) => `${a.id} ${a.condition} ${a.workflow}`)).toEqual([`${first.id} cleared new`]);
    expect(later.summary).toMatchObject({ open: 1, critical: 1, unacknowledged: 1 });
    expect(later.sensorStatus).toEqual({});
    // A week later it is still there; resolving it moves it to history.
    const muchLater = T0 + 6 * DAY;
    expect((await h.open(stopped, muchLater)).map((a) => a.id)).toEqual([first.id]);
    expect((await h.act(stopped, muchLater, first.id, 'resolve', 'Contractor reset the panel')).status).toBe('ok');
    const after = await h.alerts(stopped, muchLater + MIN);
    expect(after.summary.open).toBe(0);
    expect(after.alerts.map((a) => `${a.id} ${a.workflow}`)).toEqual([`${first.id} resolved`]);
  });

  it('reviewer repro: a sensor offline for 49 h is still offline — with or without an earlier evaluation', async () => {
    const sim = run('sensor-offline', T0);
    const seen = harness(westlake);
    const [first] = await seen.open(sim, T0 + 30 * MIN);
    const [later] = await seen.open(sim, T0 + 49 * HOUR);
    expect(later.id).toBe(first.id);
    expect(later.faultType).toBe('sensor-offline');
    expect(later.condition).toBe('active');
    expect(later.severity).toBe('critical'); // FIRE loop, far beyond 60 min

    const unseen = harness(westlake);
    const [cold] = await unseen.open(sim, T0 + 49 * HOUR);
    expect(cold.faultType).toBe('sensor-offline');
    expect(cold.sensorId).toBe('w22-gar-p2-fire-3');
    expect(cold.condition).toBe('active');
    expect(cold.severity).toBe('critical');
    expect(cold.currentValue).toBeNull();
    // …and from then on its identity is fixed.
    expect((await unseen.open(sim, T0 + 55 * HOUR)).map((a) => a.id)).toEqual([cold.id]);
  });

  it('the time an alert cleared does not move once recorded', async () => {
    const h = harness(westlake);
    const sim = startScenario({}, 'gas-leak', T0 + 71_000);
    await h.open(sim, T0 + 71_000);
    const repairedAt = T0 + 2 * MIN + 3_000;
    const stopped = stopScenario(sim, 'gas-leak', repairedAt);
    const [a] = (await h.alerts(stopped, repairedAt + 1_500)).alerts;
    expect(a.clearedAt).toBe(new Date(repairedAt + 1_500).toISOString());
    for (const t of [repairedAt + 11_000, repairedAt + 4 * MIN, repairedAt + 20 * MIN, repairedAt + 5 * HOUR]) {
      expect((await h.alerts(stopped, t)).alerts[0].clearedAt).toBe(a.clearedAt);
    }
  });
});

describe('simulated faults stay private', () => {
  it('two sessions with the same scenario in the same slot share the alert id but not acknowledgements, notes or history', async () => {
    const h = harness(westlake);
    const a = run('fire-alarm', T0 + 10_000, 'run-a');
    const b = run('fire-alarm', T0 + 40_000, 'run-b');
    const now = T0 + 10 * MIN;
    const [alertA] = await h.open(a, now);
    const [alertB] = await h.open(b, now);
    expect(alertA.id).toBe(alertB.id);
    await h.act(a, now, alertA.id, 'acknowledge');
    await h.act(a, now + 1_000, alertA.id, 'note', 'FD called');
    expect((await h.open(a, now + 2_000))[0].actions.map((x) => x.action)).toEqual(['acknowledge', 'note']);
    const [stillNew] = await h.open(b, now + 2_000);
    expect(stillNew.workflow).toBe('new');
    expect(stillNew.actions).toEqual([]);
    await h.act(a, now + 3_000, alertA.id, 'resolve', 'done');
    expect((await h.alerts(a, now + 4_000)).alerts.map((x) => x.workflow)).toEqual(['resolved']);
    expect((await h.open(b, now + 4_000)).map((x) => x.workflow)).toEqual(['new']);
    // After sim-reset (empty cookie) neither the alert nor its history exists.
    expect((await h.alerts({}, now + 5_000)).alerts).toEqual([]);
    // Restarting the scenario is a new run: a fresh alert without the old history.
    const [fresh] = await h.open(run('fire-alarm', T0 + 20_000, 'run-c'), now + 6_000);
    expect(fresh.id).toBe(alertA.id);
    expect(fresh.workflow).toBe('new');
    expect(fresh.actions).toEqual([]);
  });

  it('an alert on a sensor with no real readings and no scenario run cannot be acted on (never reaches the shared scope)', async () => {
    const h = harness(westlake);
    h.state.hidden = { 'gas-leak': { startedAt: T0 - 20 * MIN } }; // a fault in the synthetic data itself
    const [alert] = await h.open({}, T0);
    expect(alert.faultType).toBe('gas-leak');
    expect((await h.act({}, T0, alert.id, 'acknowledge')).status).toBe('not-recordable');
    expect((await h.act({}, T0, alert.id, 'note', 'x')).status).toBe('not-recordable');
    expect(h.store.records.size).toBe(0);
    expect(h.store.actions).toEqual([]);
  });
});

describe('operator actions', () => {
  it('unknown alert → not found; unknown building → not found', async () => {
    const h = harness(westlake);
    expect((await h.act({}, T0, 'fire-alarm:nope:2020-01-01T00:00:00.000Z', 'acknowledge')).status).toBe('alert-not-found');
    const result = await h.service.applyAction({ buildingId: 'nowhere', alertId: 'x', action: 'acknowledge', actor: 'Dana' }, {}, T0);
    expect(result.status).toBe('building-not-found');
    expect(await h.service.getAlerts('nowhere', {}, T0)).toBeNull();
  });

  it('request validation: note is required for note and resolve; actor is required; sizes are bounded', () => {
    const base = { buildingId: '2200-westlake', alertId: 'a:b:c', actor: 'Dana' };
    expect(AlertActionSchema.safeParse({ ...base, action: 'acknowledge' }).success).toBe(true);
    expect(AlertActionSchema.safeParse({ ...base, action: 'reopen' }).success).toBe(true);
    expect(AlertActionSchema.safeParse({ ...base, action: 'resolve' }).success).toBe(false);
    expect(AlertActionSchema.safeParse({ ...base, action: 'resolve', note: '   ' }).success).toBe(false);
    expect(AlertActionSchema.safeParse({ ...base, action: 'note' }).success).toBe(false);
    expect(AlertActionSchema.safeParse({ ...base, action: 'note', note: 'ok' }).success).toBe(true);
    expect(AlertActionSchema.safeParse({ ...base, action: 'explode' }).success).toBe(false);
    expect(AlertActionSchema.safeParse({ ...base, actor: ' ', action: 'acknowledge' }).success).toBe(false);
    expect(AlertActionSchema.safeParse({ ...base, action: 'note', note: 'x'.repeat(2001) }).success).toBe(false);
    expect(AlertActionSchema.safeParse({ ...base, actor: 'x'.repeat(81), action: 'acknowledge' }).success).toBe(false);
    expect(AlertActionSchema.safeParse({ ...base, alertId: 'x'.repeat(301), action: 'acknowledge' }).success).toBe(false);
  });

  it('acknowledge / resolve / reopen are idempotent: repeating one changes nothing and stores nothing', async () => {
    const h = harness(westlake);
    const sim = startScenario({}, 'power-loss', T0);
    const [alert] = await h.open(sim, T0);
    expect((await h.act(sim, T0, alert.id, 'reopen')).status).toBe('ok'); // not resolved: no-op
    expect(h.store.actions).toHaveLength(0);
    for (let i = 0; i < 3; i++) {
      const r = await h.act(sim, T0 + i * 1_000, alert.id, 'acknowledge', undefined, `Operator ${i}`);
      expect(r.status === 'ok' && r.alert.workflow).toBe('acknowledged');
      expect(r.status === 'ok' && r.alert.actions.map((a) => a.actor)).toEqual(['Operator 0']);
    }
    expect(h.store.actions).toHaveLength(1);
    for (let i = 0; i < 3; i++) {
      const r = await h.act(sim, T0 + 10_000 + i, alert.id, 'resolve', `fixed ${i}`);
      expect(r.status === 'ok' && r.alert.workflow).toBe('resolved');
    }
    expect(h.store.actions.map((a) => a.action)).toEqual(['acknowledge', 'resolve']);
    const reopened = await h.act(sim, T0 + 20_000, alert.id, 'reopen');
    expect(reopened.status === 'ok' && reopened.alert.workflow).toBe('new');
    await h.act(sim, T0 + 21_000, alert.id, 'reopen');
    expect(h.store.actions.map((a) => a.action)).toEqual(['acknowledge', 'resolve', 'reopen']);
    const [listed] = await h.open(sim, T0 + 30_000);
    expect(listed.workflow).toBe('new');
    expect(listed.actions).toHaveLength(3);
  });

  it(`at most ${MAX_ACTIONS_PER_ALERT} actions are kept per alert`, async () => {
    const h = harness(small('fire-alarm'));
    const sim = startScenario({}, 'fire-alarm', T0);
    const [alert] = await h.open(sim, T0);
    for (let i = 0; i < MAX_ACTIONS_PER_ALERT; i++) {
      expect((await h.act(sim, T0 + i, alert.id, 'note', `note ${i}`)).status).toBe('ok');
    }
    expect((await h.act(sim, T0 + 1_000, alert.id, 'note', 'one too many')).status).toBe('too-many-actions');
    expect((await h.act(sim, T0 + 1_001, alert.id, 'resolve', 'done')).status).toBe('too-many-actions');
    expect(h.store.actions).toHaveLength(MAX_ACTIONS_PER_ALERT);
  });
});

describe('storage is bounded and polling is light', () => {
  it('one read per request; writes only when something changed', async () => {
    const h = harness(westlake);
    const sim = startScenario({}, 'electrical-overload', T0);
    await h.alerts(sim, T0);
    expect(h.store.reads).toBe(1);
    expect(h.store.saves).toBe(1); // the new alert
    for (let i = 1; i <= 30; i++) await h.alerts(sim, T0 + i * 10_000); // five minutes of polling
    expect(h.store.reads).toBe(31);
    expect(h.store.saves).toBe(1);
    const stopped = stopScenario(sim, 'electrical-overload', T0 + 6 * MIN);
    await h.alerts(stopped, T0 + 6 * MIN + 1);
    expect(h.store.saves).toBe(2); // condition changed → one write
    for (let i = 1; i <= 60; i++) await h.alerts(stopped, T0 + 6 * MIN + i * 10_000); // ten more minutes
    expect(h.store.saves).toBe(2);
    expect(h.store.reads).toBe(92);
    // Housekeeping is opportunistic and rare, not per request.
    expect(h.store.purges).toBeLessThanOrEqual(1);
    expect(h.store.writes).toBe(h.store.saves + h.store.purges);
  });

  it('one snapshot per alert, refreshed on change — never one per action', async () => {
    const h = harness(westlake);
    const sim = startScenario({}, 'refrigeration-loss', T0);
    const [alert] = await h.open(sim, T0);
    for (let i = 0; i < 20; i++) await h.act(sim, T0 + i, alert.id, 'note', `n${i}`);
    expect(h.store.records.size).toBe(1);
    expect(h.store.actions.every((a) => !('snapshot' in a))).toBe(true);
    const [record] = [...h.store.records.values()];
    expect(record.snapshot.id).toBe(alert.id);
    expect(record.snapshot.actions).toEqual([]);
    expect(record.baseline).toHaveLength(288);
  });

  it('simulated records and their actions are deleted after 7 days; shared ones are kept', async () => {
    const h = harness(westlake);
    const sim = startScenario({}, 'fire-alarm', T0);
    const [alert] = await h.open(sim, T0);
    await h.act(sim, T0, alert.id, 'acknowledge');
    h.store.records.set('2200-westlake||real-1', { ...[...h.store.records.values()][0], id: 'real-1', scope: '' });
    h.store.actions.push({ id: 'shared', alertId: 'real-1', action: 'note', actor: 'Dana', note: 'x', createdAt: new Date(T0).toISOString(), scope: '', simulated: false });
    // Six days on (cut-off = now − 7 days): everything is kept.
    await h.store.purgeSimulated(new Date(T0 + 6 * DAY - SIMULATED_RETENTION_MS));
    expect(h.store.records.size).toBe(2);
    expect(h.store.actions).toHaveLength(2);
    // Eight days on: the simulated record and its action are gone.
    await h.store.purgeSimulated(new Date(T0 + 8 * DAY - SIMULATED_RETENTION_MS));
    expect([...h.store.records.values()].map((r) => r.scope)).toEqual(['']);
    expect(h.store.actions.map((a) => a.id)).toEqual(['shared']);
  });
});

describe('degraded mode: the registry is unavailable', () => {
  it('GET still returns live detection, flagged as degraded; actions are refused, not lost silently', async () => {
    const h = harness(westlake);
    const sim = startScenario({}, 'hvac-zone-overheat', T0);
    const [alert] = await h.open(sim, T0);
    await h.act(sim, T0, alert.id, 'acknowledge');

    h.store.failing = true;
    const degraded = await h.alerts(sim, T0 + 10_000);
    expect(degraded.degraded).toBe(DEGRADED_MESSAGE);
    expect(degraded.alerts.map((a) => `${a.faultType} ${a.severity} ${a.condition}`)).toEqual(['hvac-zone-temp critical active']);
    expect(degraded.summary.open).toBe(1);
    expect(degraded.sensorStatus).toEqual({ [alert.sensorId]: 'alert' });
    expect(h.state.logged.length).toBeGreaterThan(0);
    expect((await h.act(sim, T0 + 11_000, alert.id, 'note', 'lost?')).status).toBe('unavailable');
    // A healthy building is still reported healthy.
    const healthy = await h.alerts({}, T0 + 12_000);
    expect(healthy.alerts).toEqual([]);
    expect(healthy.degraded).toBe(DEGRADED_MESSAGE);

    h.store.failing = false;
    const back = await h.alerts(sim, T0 + 20_000);
    expect(back.degraded).toBeUndefined();
    expect(back.alerts.map((a) => a.workflow)).toEqual(['acknowledged']);
  });
});

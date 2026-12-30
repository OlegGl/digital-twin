/**
 * Spec §2 (alert model) and §5 (API shape): workflow from the action history,
 * ordering, summary counts, live status, and history that outlives the window.
 */
import { describe, expect, it } from 'vitest';
import { assembleAlerts, deriveWorkflow, historicalAlertIds, withActions, type StoredAction } from '@/lib/monitoring/assemble';
import { SCENARIOS, startScenario, stopScenario } from '@/lib/monitoring/scenarios';
import type { Alert, AlertActionType, SimulationState } from '@/lib/monitoring/types';
import { DAY0, evaluate, HOUR, MIN, westlake } from './helpers';

const NOW = DAY0 + 14 * HOUR;

let seq = 0;
function action(alertId: string, type: AlertActionType, minutesAfter: number, extra: Partial<StoredAction> = {}): StoredAction {
  return {
    id: `act-${++seq}`, alertId, action: type, actor: 'Dana', scope: 'run-1', simulated: true,
    createdAt: new Date(NOW + minutesAfter * MIN).toISOString(), ...extra,
  };
}

function allScenarios(now: number): SimulationState {
  let sim: SimulationState = {};
  for (const s of SCENARIOS) sim = startScenario(sim, s.id, now);
  return sim;
}

describe('workflow', () => {
  it('new → acknowledged → resolved → (reopen) new', () => {
    expect(deriveWorkflow([])).toBe('new');
    expect(deriveWorkflow([{ action: 'note' }])).toBe('new');
    expect(deriveWorkflow([{ action: 'acknowledge' }])).toBe('acknowledged');
    expect(deriveWorkflow([{ action: 'acknowledge' }, { action: 'note' }])).toBe('acknowledged');
    expect(deriveWorkflow([{ action: 'acknowledge' }, { action: 'resolve' }])).toBe('resolved');
    expect(deriveWorkflow([{ action: 'resolve' }, { action: 'reopen' }])).toBe('new');
    expect(deriveWorkflow([{ action: 'resolve' }, { action: 'reopen' }, { action: 'acknowledge' }])).toBe('acknowledged');
  });

  it('actions are attached oldest first and never expose storage fields', () => {
    const [alert] = evaluate(westlake, NOW, startScenario({}, 'fire-alarm', NOW));
    const merged = withActions(alert, [
      action(alert.id, 'note', 5, { note: 'FD on site' }),
      action(alert.id, 'acknowledge', 1),
    ]);
    expect(merged.actions.map((a) => a.action)).toEqual(['acknowledge', 'note']);
    expect(merged.workflow).toBe('acknowledged');
    expect(merged.actions[1].note).toBe('FD on site');
    expect(Object.keys(merged.actions[0]).sort()).toEqual(['action', 'actor', 'alertId', 'createdAt', 'id']);
  });
});

describe('assembleAlerts', () => {
  const detected = evaluate(westlake, NOW, allScenarios(NOW));

  it('healthy building: nothing open, every sensor counted', () => {
    const r = assembleAlerts(westlake, [], [], [], NOW);
    expect(r.buildingId).toBe('2200-westlake');
    expect(r.generatedAt).toBe(new Date(NOW).toISOString());
    expect(r.alerts).toEqual([]);
    expect(r.summary).toEqual({ critical: 0, warning: 0, info: 0, open: 0, unacknowledged: 0, sensorsTotal: 510, sensorsOffline: 0 });
    expect(r.sensorStatus).toEqual({});
    expect(r.structureStatus).toEqual({});
  });

  it('orders open alerts critical → warning, newest first, and counts them', () => {
    const r = assembleAlerts(westlake, detected, [], [], NOW);
    expect(r.alerts).toHaveLength(10);
    const expectedCritical = SCENARIOS.filter((s) => s.expectedSeverity === 'critical').length;
    expect(r.summary).toEqual({
      critical: expectedCritical, warning: 10 - expectedCritical, info: 0, open: 10, unacknowledged: 10,
      sensorsTotal: 510, sensorsOffline: 1,
    });
    const severities = r.alerts.map((a) => a.severity);
    expect(severities).toEqual([...severities].sort((a, b) => (a === b ? 0 : a === 'critical' ? -1 : 1)));
    for (let i = 1; i < r.alerts.length; i++) {
      if (r.alerts[i].severity === r.alerts[i - 1].severity) {
        expect(r.alerts[i].startedAt <= r.alerts[i - 1].startedAt).toBe(true);
      }
    }
  });

  it('sensorStatus marks sensors in alarm; structureStatus has the worst open severity per structure', () => {
    const r = assembleAlerts(westlake, detected, [], [], NOW);
    expect(Object.keys(r.sensorStatus).sort()).toEqual(SCENARIOS.map((s) => s.sensorId).sort());
    for (const s of SCENARIOS) {
      expect(r.sensorStatus[s.sensorId]).toBe(s.expectedSeverity === 'critical' ? 'alert' : 'warning');
    }
    const worst: Record<string, string> = {};
    for (const a of detected) {
      if (worst[a.structureId!] !== 'critical') worst[a.structureId!] = a.severity;
    }
    expect(r.structureStatus).toEqual(worst);
  });

  it('acknowledged alerts stay open; resolved ones move after the open ones and leave the counts', () => {
    const fire = detected.find((a) => a.faultType === 'fire-alarm')!;
    const gas = detected.find((a) => a.faultType === 'gas-leak')!;
    const r = assembleAlerts(westlake, detected, [
      action(fire.id, 'acknowledge', 1),
      action(gas.id, 'acknowledge', 2),
      action(gas.id, 'resolve', 9, { note: 'Valve replaced' }),
    ], [], NOW + 10 * MIN);
    expect(r.alerts).toHaveLength(10);
    expect(r.alerts[9].id).toBe(gas.id);
    expect(r.alerts[9].workflow).toBe('resolved');
    expect(r.alerts.slice(0, 9).every((a) => a.workflow !== 'resolved')).toBe(true);
    expect(r.alerts.find((a) => a.id === fire.id)!.workflow).toBe('acknowledged');
    expect(r.summary.open).toBe(9);
    expect(r.summary.unacknowledged).toBe(8);
    expect(r.summary.critical + r.summary.warning + r.summary.info).toBe(9);
    // Its structure no longer counts the resolved alert.
    // The gas line is in the hotel tower (aria), which still has other open alerts…
    const others = r.alerts.slice(0, 9).filter((a) => a.structureId === gas.structureId);
    expect(gas.structureId).toBe('aria');
    expect(others.length).toBeGreaterThan(0);
    expect(r.structureStatus.aria).toBe('critical');
  });

  it('a structure whose only open alert is resolved drops out of structureStatus', () => {
    // The fire alarm is the critical alert in Arte; the overload there is a warning.
    const fire = detected.find((a) => a.faultType === 'fire-alarm')!;
    const overload = detected.find((a) => a.faultType === 'electrical-overload')!;
    expect(fire.structureId).toBe('arte');
    expect(overload.structureId).toBe('arte');
    expect(detected.filter((a) => a.structureId === 'arte')).toHaveLength(2);
    const before = assembleAlerts(westlake, detected, [], [], NOW);
    expect(before.structureStatus.arte).toBe('critical');
    const oneResolved = assembleAlerts(westlake, detected, [action(fire.id, 'resolve', 1, { note: 'x' })], [], NOW);
    expect(oneResolved.structureStatus.arte).toBe('warning');
    const bothResolved = assembleAlerts(westlake, detected, [
      action(fire.id, 'resolve', 1, { note: 'x' }),
      action(overload.id, 'resolve', 2, { note: 'y' }),
    ], [], NOW);
    expect(bothResolved.structureStatus.arte).toBeUndefined();
    expect(Object.keys(bothResolved.structureStatus).sort()).toEqual(['aria', 'azur', 'gar', 'wfm']);
  });

  it('an alert whose condition has cleared stays open, but its sensor is no longer "in alarm"', () => {
    const sim = startScenario({}, 'power-loss', NOW);
    const stopped = stopScenario(sim, 'power-loss', NOW + 5 * MIN);
    const r = assembleAlerts(westlake, evaluate(westlake, NOW + 15 * MIN, stopped), [], [], NOW + 15 * MIN);
    expect(r.alerts).toHaveLength(1);
    expect(r.alerts[0].condition).toBe('cleared');
    expect(r.summary.open).toBe(1);
    expect(r.summary.critical).toBe(1);
    expect(r.sensorStatus).toEqual({});
    expect(r.structureStatus).toEqual({ [r.alerts[0].structureId!]: 'critical' });
  });
});

describe('history after the alert has left the telemetry', () => {
  const [fire] = evaluate(westlake, NOW, startScenario({}, 'fire-alarm', NOW));

  it('a resolved alert remains listable from its stored snapshot', () => {
    const actions = [action(fire.id, 'acknowledge', 1), action(fire.id, 'resolve', 5, { note: 'False alarm — drain valve' })];
    expect(historicalAlertIds([], actions)).toEqual([fire.id]);
    const r = assembleAlerts(westlake, [], actions, [fire], NOW + DAY0);
    expect(r.alerts).toHaveLength(1);
    expect(r.alerts[0].workflow).toBe('resolved');
    expect(r.alerts[0].condition).toBe('cleared');
    expect(r.alerts[0].clearedAt).toBeDefined();
    expect(r.alerts[0].actions).toHaveLength(2);
    expect(r.summary.open).toBe(0);
    expect(r.sensorStatus).toEqual({});
  });

  it('a simulated alert that was never resolved disappears with its simulation', () => {
    expect(historicalAlertIds([], [action(fire.id, 'acknowledge', 1)])).toEqual([]);
    expect(historicalAlertIds([], [action(fire.id, 'resolve', 1, { note: 'x' }), action(fire.id, 'reopen', 2)])).toEqual([]);
  });

  it('an alert from real telemetry stays open until an operator resolves it', () => {
    const actions = [action(fire.id, 'acknowledge', 1, { scope: '', simulated: false })];
    expect(historicalAlertIds([], actions)).toEqual([fire.id]);
    const r = assembleAlerts(westlake, [], actions, [fire], NOW + DAY0);
    expect(r.alerts[0].workflow).toBe('acknowledged');
    expect(r.summary.open).toBe(1);
  });

  it('alerts that are still detected are not duplicated from history', () => {
    const actions = [action(fire.id, 'acknowledge', 1)];
    expect(historicalAlertIds([fire], actions)).toEqual([]);
    const r = assembleAlerts(westlake, [fire], actions, [fire as Alert], NOW);
    expect(r.alerts).toHaveLength(1);
  });
});

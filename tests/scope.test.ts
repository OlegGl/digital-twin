/**
 * Operator actions on simulated alerts are isolated per scenario run: alert
 * ids are grid-aligned, so two sessions starting the same scenario in the same
 * slot get the same id and must not share acknowledgements or history.
 */
import { describe, expect, it } from 'vitest';
import { assembleAlerts, historicalAlertIds, type StoredAction } from '@/lib/monitoring/assemble';
import { parseSimulation, serializeSimulation, startScenario, stopScenario } from '@/lib/monitoring/scenarios';
import { SHARED_SCOPE, alertScope, readableScopes, runScope, sensorScope, simulationFor } from '@/lib/monitoring/scope';
import type { SimulationState } from '@/lib/monitoring/types';
import { DAY0, evaluate, HOUR, MIN, westlake } from './helpers';

const NOW = DAY0 + 14 * HOUR;

describe('scenario runs', () => {
  it('every start gets its own run id, which survives the cookie round trip', () => {
    const a = startScenario({}, 'fire-alarm', NOW);
    const b = startScenario({}, 'fire-alarm', NOW);
    expect(a['fire-alarm']!.runId).toBeTruthy();
    expect(a['fire-alarm']!.runId).not.toBe(b['fire-alarm']!.runId);
    expect(parseSimulation(serializeSimulation(a))['fire-alarm']!.runId).toBe(a['fire-alarm']!.runId);
    expect(stopScenario(a, 'fire-alarm', NOW + MIN)['fire-alarm']!.runId).toBe(a['fire-alarm']!.runId);
  });

  it('two sessions starting the same scenario in the same slot get the same alert id but different scopes', () => {
    // Both onsets fall between the same two grid samples.
    const a = startScenario({}, 'fire-alarm', NOW + 5_000);
    const b = startScenario({}, 'fire-alarm', NOW + 20_000);
    const [alertA] = evaluate(westlake, NOW + 30_000, a);
    const [alertB] = evaluate(westlake, NOW + 30_000, b);
    expect(alertA.id).toBe(alertB.id);
    const scopeA = alertScope(alertA, a, NOW + 30_000);
    const scopeB = alertScope(alertB, b, NOW + 30_000);
    expect(scopeA).toBe(a['fire-alarm']!.runId);
    expect(scopeB).toBe(b['fire-alarm']!.runId);
    expect(scopeA).not.toBe(scopeB);
    expect(readableScopes('2200-westlake', a)).toEqual([SHARED_SCOPE, scopeA]);
    expect(readableScopes('2200-westlake', b)).toEqual([SHARED_SCOPE, scopeB]);
  });
});

describe('alertScope', () => {
  const sim = startScenario({}, 'gas-leak', NOW);
  const [gas] = evaluate(westlake, NOW, sim);

  it('is the run id while the scenario runs and after it was stopped', () => {
    expect(alertScope(gas, sim, NOW)).toBe(sim['gas-leak']!.runId);
    const stopped = stopScenario(sim, 'gas-leak', NOW + 3 * MIN);
    const [cleared] = evaluate(westlake, NOW + 10 * MIN, stopped);
    expect(cleared.condition).toBe('cleared');
    expect(alertScope(cleared, stopped, NOW + 10 * MIN)).toBe(sim['gas-leak']!.runId);
  });

  it('is shared ("") without a simulation, for another sensor or another building', () => {
    expect(alertScope(gas, {}, NOW)).toBe(SHARED_SCOPE);
    expect(alertScope(gas, startScenario({}, 'fire-alarm', NOW), NOW)).toBe(SHARED_SCOPE);
    expect(alertScope({ ...gas, buildingId: 'cascade-commons' }, sim, NOW)).toBe(SHARED_SCOPE);
  });

  // Spec §2 "Simulated faults stay private": an alert on a sensor targeted by a scenario run in the
  // requester's simulation is ALWAYS scoped to that run — overlap with the episode is irrelevant.
  // (An earlier revision scoped by overlap; a run that ended a day ago could then push its echo into
  // the shared scope. These two cases used to expect '' and were the bypass.)
  it('is the run id for any run on the sensor, even one that does not overlap the episode', () => {
    const cleared = { ...gas, clearedAt: new Date(NOW + 5 * MIN).toISOString() };
    const laterRun: SimulationState = { 'gas-leak': { startedAt: NOW + HOUR, runId: 'later' } };
    expect(alertScope(cleared, laterRun, NOW + 2 * HOUR)).toBe('later');
    const earlierRun: SimulationState = { 'gas-leak': { startedAt: NOW - 5 * HOUR, endedAt: NOW - 4 * HOUR, runId: 'earlier' } };
    expect(alertScope(gas, earlierRun, NOW)).toBe('earlier');
  });

  it('sensorScope: the run for a simulated sensor, "" only for a sensor on real readings, otherwise nothing may be recorded', () => {
    const real = new Set(['w22-res-f207-fire-2']);
    expect(sensorScope('2200-westlake', gas.sensorId, sim, real)).toBe(sim['gas-leak']!.runId);
    expect(sensorScope('2200-westlake', 'w22-res-f207-fire-2', sim, real)).toBe(SHARED_SCOPE);
    expect(sensorScope('2200-westlake', 'w22-res-f207-fire-2', startScenario({}, 'fire-alarm', NOW), real)).not.toBe(SHARED_SCOPE);
    expect(sensorScope('2200-westlake', gas.sensorId, {}, real)).toBeNull();
    expect(sensorScope('cascade-commons', gas.sensorId, sim, real)).toBeNull();
  });

  it('runs without a runId (older cookies) still get a scope of their own', () => {
    const legacy: SimulationState = { 'gas-leak': { startedAt: sim['gas-leak']!.startedAt } };
    const scope = alertScope(gas, legacy, NOW);
    expect(scope).not.toBe(SHARED_SCOPE);
    expect(scope).toBe(runScope(legacy['gas-leak']!));
    expect(scope).toMatch(/^[a-z0-9-]{1,32}$/);
  });

  it('readable scopes only include runs of scenarios on that building', () => {
    expect(readableScopes('cascade-commons', sim)).toEqual([SHARED_SCOPE]);
    expect(readableScopes('2200-westlake', {})).toEqual([SHARED_SCOPE]);
  });
});

describe('detection cache key', () => {
  it('carries the full simulation state of the building, run ids included', () => {
    const a = startScenario({}, 'fire-alarm', NOW);
    const b = { 'fire-alarm': { ...a['fire-alarm']!, runId: 'other-run' } };
    expect(JSON.stringify(simulationFor('2200-westlake', a))).not.toBe(JSON.stringify(simulationFor('2200-westlake', b)));
    expect(JSON.stringify(simulationFor('2200-westlake', a))).toContain(a['fire-alarm']!.runId!);
    expect(JSON.stringify(simulationFor('2200-westlake', stopScenario(a, 'fire-alarm', NOW + 1)))).not.toBe(
      JSON.stringify(simulationFor('2200-westlake', a)),
    );
    expect(simulationFor('cascade-commons', a)).toEqual({});
  });
});

describe('after sim-reset', () => {
  it('with only shared-scope actions readable, a simulated alert and its history are gone', () => {
    const sim = startScenario({}, 'fire-alarm', NOW);
    const [fire] = evaluate(westlake, NOW, sim);
    const scope = alertScope(fire, sim, NOW);
    const mine: StoredAction[] = [
      { id: '1', alertId: fire.id, action: 'acknowledge', actor: 'Dana', createdAt: new Date(NOW + MIN).toISOString(), scope, simulated: true },
      { id: '2', alertId: fire.id, action: 'resolve', actor: 'Dana', note: 'done', createdAt: new Date(NOW + 2 * MIN).toISOString(), scope, simulated: true },
    ];
    // While the run is in the cookie: resolved, listed after the open ones.
    const during = assembleAlerts(westlake, [fire], mine, [], NOW + 3 * MIN);
    expect(during.alerts.map((a) => a.workflow)).toEqual(['resolved']);
    // After reset the store returns nothing for scope '' — nothing detected, nothing listed.
    const visible = mine.filter((a) => readableScopes('2200-westlake', {}).includes(a.scope));
    expect(visible).toEqual([]);
    expect(historicalAlertIds([], visible)).toEqual([]);
    expect(assembleAlerts(westlake, evaluate(westlake, NOW + 3 * MIN), visible, [], NOW + 3 * MIN).alerts).toEqual([]);
  });
});

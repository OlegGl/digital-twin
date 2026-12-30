/**
 * Scoping of operator actions on simulated alerts. Pure.
 *
 * Synthetic faults live in the requester's `dt_sim` cookie, but alert ids are
 * tied to the 5-minute grid — two people simulating the same scenario in the
 * same slot get the same alert id. Their acknowledgements, notes and history
 * are kept apart by storing each action under the scenario run's id; actions
 * on alerts from real telemetry use the shared scope ''.
 */
import { SCENARIOS } from './scenarios';
import type { Alert, ScenarioRun, SimulationState } from './types';

/** Scope shared by everyone: alerts that do not come from a simulated fault. */
export const SHARED_SCOPE = '';

/** The scope of one scenario run: its `runId` (a stable stand-in for runs started before runIds existed). */
export function runScope(run: ScenarioRun): string {
  return run.runId ?? `s${Math.round(run.startedAt).toString(36)}`;
}

/** Scopes a requester may read for a building: the shared one plus their own scenario runs. */
export function readableScopes(buildingId: string, simulation: SimulationState): string[] {
  const scopes = [SHARED_SCOPE];
  for (const scenario of SCENARIOS) {
    const run = simulation[scenario.id];
    if (run && scenario.buildingId === buildingId) {
      const scope = runScope(run);
      if (!scopes.includes(scope)) scopes.push(scope);
    }
  }
  return scopes;
}

/**
 * Where an action on this alert is stored: the run id of the scenario run (in
 * the requester's simulation) that targets the alert's sensor and overlaps the
 * alert's episode — otherwise the shared scope.
 */
export function alertScope(
  alert: Pick<Alert, 'buildingId' | 'sensorId' | 'startedAt' | 'clearedAt'>,
  simulation: SimulationState,
  now: number,
): string {
  const episodeStart = new Date(alert.startedAt).getTime();
  const episodeEnd = alert.clearedAt ? new Date(alert.clearedAt).getTime() : now;
  for (const scenario of SCENARIOS) {
    const run = simulation[scenario.id];
    if (!run || scenario.buildingId !== alert.buildingId || scenario.sensorId !== alert.sensorId) continue;
    const runEnd = run.endedAt ?? Infinity;
    if (episodeStart <= runEnd && episodeEnd >= run.startedAt) return runScope(run);
  }
  return SHARED_SCOPE;
}

/**
 * The part of the simulation state that can affect a building, in a stable
 * order — run ids, start and end times included. Used as the cache key of a
 * detection, so any change to a run is a different key.
 */
export function simulationFor(buildingId: string, simulation: SimulationState): SimulationState {
  const relevant: SimulationState = {};
  for (const scenario of SCENARIOS) {
    const run = simulation[scenario.id];
    if (run && scenario.buildingId === buildingId) relevant[scenario.id] = run;
  }
  return relevant;
}

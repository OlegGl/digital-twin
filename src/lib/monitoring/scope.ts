/**
 * Scoping of operator actions on simulated alerts. Pure.
 *
 * Synthetic faults live in the requester's `dt_sim` cookie, but alert ids are
 * tied to the 5-minute grid — two people simulating the same scenario in the
 * same slot get the same alert id. Their acknowledgements, notes and history
 * are kept apart by storing each action under the scenario run's id; actions
 * on alerts from real telemetry use the shared scope ''.
 */
import { ALL_SCENARIOS } from './scenarios';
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
  for (const scenario of ALL_SCENARIOS) {
    const run = simulation[scenario.id];
    if (run && scenario.buildingId === buildingId) {
      const scope = runScope(run);
      if (!scopes.includes(scope)) scopes.push(scope);
    }
  }
  return scopes;
}

/**
 * The scenario run (in the requester's simulation) that targets a sensor —
 * the most recently started one, should there be several.
 */
export function runForSensor(buildingId: string, sensorId: string, simulation: SimulationState): ScenarioRun | undefined {
  let latest: ScenarioRun | undefined;
  for (const scenario of ALL_SCENARIOS) {
    const run = simulation[scenario.id];
    if (!run || scenario.buildingId !== buildingId || scenario.sensorId !== sensorId) continue;
    if (!latest || run.startedAt > latest.startedAt) latest = run;
  }
  return latest;
}

/**
 * Where an alert and the actions on it are stored: an alert on a sensor that
 * is the target of ANY scenario run in the requester's simulation belongs to
 * that run — whether or not the run overlaps the alert's episode (the run's
 * data can raise alerts long after it ended, e.g. through the baseline).
 * Otherwise the shared scope; the caller must still refuse to write an alert
 * on a sensor without real readings there (see `sensorScope`).
 */
export function alertScope(
  alert: Pick<Alert, 'buildingId' | 'sensorId'>,
  simulation: SimulationState,
  /** Kept for callers of the earlier signature; the scope no longer depends on time. */
  now?: number,
): string {
  void now;
  const run = runForSensor(alert.buildingId, alert.sensorId, simulation);
  return run ? runScope(run) : SHARED_SCOPE;
}

/**
 * Scope for anything recorded about a sensor, or `null` when nothing may be
 * recorded: a sensor that is neither simulated by the requester nor on real
 * readings has no business in the shared scope.
 */
export function sensorScope(
  buildingId: string,
  sensorId: string,
  simulation: SimulationState,
  realSensorIds: ReadonlySet<string>,
): string | null {
  const run = runForSensor(buildingId, sensorId, simulation);
  if (run) return runScope(run);
  return realSensorIds.has(sensorId) ? SHARED_SCOPE : null;
}

/**
 * The part of the simulation state that can affect a building, in a stable
 * order — run ids, start and end times included. Used as the cache key of a
 * detection, so any change to a run is a different key.
 */
export function simulationFor(buildingId: string, simulation: SimulationState): SimulationState {
  const relevant: SimulationState = {};
  for (const scenario of ALL_SCENARIOS) {
    const run = simulation[scenario.id];
    if (run && scenario.buildingId === buildingId) relevant[scenario.id] = run;
  }
  return relevant;
}

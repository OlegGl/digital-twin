/**
 * The fault simulator's state arrives in two browser cookies (`dt_sim`,
 * `dt_sim_hist`). Starting and stopping faults needs `simulator.run`, so the
 * cookies of someone WITHOUT that permission are not taken at their word: only
 * the runs that someone with the permission registered (`POST /api/simulator`)
 * are applied. A technician therefore sees the test faults an operator
 * started in the same browser, and cannot make up their own. SERVER ONLY.
 */
import { can, type Session } from '@/lib/platform';
import { parseSimulation, parseSimulationHistory } from '@/lib/monitoring/scenarios';
import { SIM_COOKIE, SIM_HISTORY_COOKIE, type ScenarioId, type SimulationState } from '@/lib/monitoring/types';
import { auth, authEnforced } from './index';
import { currentSessionOrNull } from './tenantContext';

type CookieJar = { cookies: { get(name: string): { value: string } | undefined } };

export interface RequestSimulation {
  simulation: SimulationState;
  history: string[];
}

/** Restricts a parsed simulation to the runs `session` may see. */
export async function filterSimulation(session: Session | null, input: RequestSimulation): Promise<RequestSimulation> {
  if (!authEnforced()) return input;
  if (!session) return { simulation: {}, history: [] };
  if (can(session.user.role, 'simulator.run')) return input;
  const runIds = [
    ...Object.values(input.simulation).map((r) => r?.runId).filter((id): id is string => !!id),
    ...input.history,
  ];
  if (runIds.length === 0) return { simulation: {}, history: [] };
  let known: Set<string>;
  try {
    known = await auth().visibleSimulationRuns(session, runIds);
  } catch (err) {
    console.error('[auth] could not check simulator runs; ignoring the simulation cookie:', err);
    known = new Set();
  }
  const simulation: SimulationState = {};
  for (const [id, run] of Object.entries(input.simulation)) {
    if (run?.runId && known.has(run.runId)) simulation[id as ScenarioId] = run;
  }
  return { simulation, history: input.history.filter((id) => known.has(id)) };
}

/** The simulation to apply to this request, for the caller of the current guarded handler. */
export function requestSimulation(request: CookieJar): Promise<RequestSimulation> {
  return filterSimulation(currentSessionOrNull(), {
    simulation: parseSimulation(request.cookies.get(SIM_COOKIE)?.value),
    history: parseSimulationHistory(request.cookies.get(SIM_HISTORY_COOKIE)?.value),
  });
}

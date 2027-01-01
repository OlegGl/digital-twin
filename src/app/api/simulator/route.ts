import type { NextRequest } from 'next/server';
import { auth, authEnforced, requestContext } from '@/lib/auth';
import { authErrorResponse, badRequest, json, readJson } from '@/lib/auth/http';
import { currentSession, guarded } from '@/lib/auth/route';
import { cookieRunIds } from '@/lib/incidents/http';
import { incidents } from '@/lib/incidents/service';
import { getScenario, parseSimulation } from '@/lib/monitoring/scenarios';
import type { ScenarioId } from '@/lib/monitoring/types';

// POST /api/simulator { simulation: SimulationState } → { started, stopped }
// Called by the simulator whenever a test fault is started or stopped. It needs
// `simulator.run`, records the run ids (so that other roles are shown these runs
// and no others — see src/lib/auth/simulation.ts) and writes the audit trail.
// The simulation itself still travels in the browser's `dt_sim` cookie.
export const POST = guarded('simulator.run', async (request: NextRequest) => {
  const body = await readJson(request);
  if (!body || typeof body.simulation !== 'object' || body.simulation === null) return badRequest('simulation is required');
  const state = parseSimulation(encodeURIComponent(JSON.stringify(body.simulation)));
  const runs = Object.entries(state).flatMap(([id, run]) =>
    run?.runId
      ? [{
          runId: run.runId,
          scenarioId: id,
          buildingId: getScenario(id as ScenarioId).buildingId,
          startedBy: null,
          endedAt: run.endedAt !== undefined ? new Date(run.endedAt).toISOString() : null,
        }]
      : [],
  );
  if (!authEnforced()) return json({ started: [], stopped: [] });
  try {
    return json(await auth().registerSimulation(currentSession(), runs, requestContext(request)));
  } catch (err) {
    return authErrorResponse(err, 'POST /api/simulator');
  }
});

// DELETE /api/simulator → { incidents, workOrders }
// The simulator's "Reset all": removes the test data the caller's simulated faults left behind —
// the simulated incidents of the runs in THIS browser's simulator cookies (`dt_sim`, `dt_sim_hist`)
// and the test work orders raised for them (the stand-in maintenance system's rows included).
// Only ever simulated incidents: the store binds every statement to a non-empty scope.
export const DELETE = guarded('simulator.run', async (request: NextRequest) => {
  try {
    return json(await incidents.removeSimulated(currentSession(), cookieRunIds(request)));
  } catch (err) {
    return authErrorResponse(err, 'DELETE /api/simulator');
  }
});

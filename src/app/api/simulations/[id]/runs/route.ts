import { guarded } from '@/lib/auth/route';
import { answer, caller, notFound, ok } from '@/lib/simulations/http';
import { simulations } from '@/lib/simulations/server';

export const dynamic = 'force-dynamic';

type Ctx = { params: Promise<{ id: string }> };

/** GET /api/simulations/[id]/runs — the stored runs, newest first → { simulationId, runs: RunHeader[] } · 404. */
export const GET = guarded('whatif.run', async (_request: Request, { params }: Ctx) => {
  const { id } = await params;
  return answer(async () => {
    const runs = await simulations().runs(caller(), id);
    return runs ? ok({ simulationId: id, runs }) : notFound();
  });
});

/**
 * POST /api/simulations/[id]/runs — runs the simulation now (no body), stores
 * the run and returns it. The newest 20 runs of a simulation are kept.
 *
 * It is a calculation stored with the simulation and nothing else: no alert,
 * no incident, no work order, no simulator state, no cookie.
 *
 * → 201 { run: SimulationRun } · 400 { error, issues } when the building can no longer take the configuration · 404.
 */
export const POST = guarded('whatif.run', async (_request: Request, { params }: Ctx) => {
  const { id } = await params;
  return answer(async () => {
    const run = await simulations().run(caller(), id);
    return run ? ok({ run }, 201) : notFound();
  });
});

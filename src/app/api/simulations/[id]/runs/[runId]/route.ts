import { guarded } from '@/lib/auth/route';
import { answer, caller, notFound, ok } from '@/lib/simulations/http';
import { simulations } from '@/lib/simulations/server';

export const dynamic = 'force-dynamic';

/** GET /api/simulations/[id]/runs/[runId] — a stored run → { run: SimulationRun } · 404. */
export const GET = guarded('whatif.run', async (_request: Request, { params }: { params: Promise<{ id: string; runId: string }> }) => {
  const { id, runId } = await params;
  return answer(async () => {
    const run = await simulations().getRun(caller(), id, runId);
    return run ? ok({ run }) : notFound('No such run');
  });
});

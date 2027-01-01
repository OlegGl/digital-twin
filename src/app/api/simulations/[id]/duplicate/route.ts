import { guarded } from '@/lib/auth/route';
import { answer, caller, notFound, ok } from '@/lib/simulations/http';
import { simulations } from '@/lib/simulations/server';

export const dynamic = 'force-dynamic';

/** POST /api/simulations/[id]/duplicate — a copy named "<name> (copy)", without runs → 201 { simulation: SimulationView } · 404. */
export const POST = guarded('whatif.run', async (_request: Request, { params }: { params: Promise<{ id: string }> }) => {
  const { id } = await params;
  return answer(async () => {
    const simulation = await simulations().duplicate(caller(), id);
    return simulation ? ok({ simulation }, 201) : notFound();
  });
});

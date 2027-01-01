import { guarded } from '@/lib/auth/route';
import { answer, caller, fail, jsonBody, notFound, ok } from '@/lib/simulations/http';
import { simulations } from '@/lib/simulations/server';
import { SimulationUpdateSchema } from '@/lib/simulations/types';

export const dynamic = 'force-dynamic';

type Ctx = { params: Promise<{ id: string }> };

/** GET /api/simulations/[id] → { simulation: SimulationView } · 404 when the caller's organisation has no such simulation. */
export const GET = guarded('whatif.run', async (_request: Request, { params }: Ctx) => {
  const { id } = await params;
  return answer(async () => {
    const simulation = await simulations().get(caller(), id);
    return simulation ? ok({ simulation }) : notFound();
  });
});

/**
 * PUT /api/simulations/[id]  { name, description?, window, items } — replaces the simulation (its building stays).
 * Stored runs are kept: each holds a snapshot of what it ran.
 *
 * → { simulation: SimulationView } · 400 { error, issues } · 404.
 */
export const PUT = guarded('whatif.run', async (request: Request, { params }: Ctx) => {
  const { id } = await params;
  let body: unknown;
  try {
    body = await jsonBody(request);
    const simulation = await simulations().update(caller(), id, SimulationUpdateSchema.parse(body));
    return simulation ? ok({ simulation }) : notFound();
  } catch (err) {
    return fail(err, body);
  }
});

/** DELETE /api/simulations/[id] — deletes the simulation and its stored runs → { deleted: true } · 404. */
export const DELETE = guarded('whatif.run', async (_request: Request, { params }: Ctx) => {
  const { id } = await params;
  return answer(async () => ((await simulations().remove(caller(), id)) ? ok({ deleted: true }) : notFound()));
});

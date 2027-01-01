import type { NextRequest } from 'next/server';
import { z } from 'zod';
import { guarded } from '@/lib/auth/route';
import { caller, fail, jsonBody, ok } from '@/lib/simulations/http';
import { simulations } from '@/lib/simulations/server';

export const dynamic = 'force-dynamic';

const BodySchema = z.object({ buildingId: z.string().min(1).max(120) }).strict();

/**
 * POST /api/simulations/restore-starters  { buildingId } — adds the starter
 * simulations that are missing (deleted ones come back as they were shipped;
 * one that was edited is still there and is left alone).
 *
 * → { buildingId, restored: string[] (starter keys), simulations: SimulationView[] } · 404 when the building has no behaviour model.
 */
export const POST = guarded('whatif.run', async (request: NextRequest) => {
  let body: unknown;
  try {
    body = await jsonBody(request);
    const { buildingId } = BodySchema.parse(body);
    return ok({ buildingId, ...(await simulations().restoreStarters(caller(), buildingId)) });
  } catch (err) {
    return fail(err, body);
  }
});

import type { NextRequest } from 'next/server';
import { guarded } from '@/lib/auth/route';
import { bad, caller, fail, jsonBody, ok } from '@/lib/simulations/http';
import { simulations } from '@/lib/simulations/server';
import { SimulationCreateSchema } from '@/lib/simulations/types';

export const dynamic = 'force-dynamic';

/**
 * GET /api/simulations?buildingId=…  — the building's saved simulations, oldest
 * first, each with its window and items in words and its last run's header.
 * The first read for a tenant and building adds the starter simulations.
 *
 * → { buildingId, simulations: SimulationView[] } · 404 when the building has no behaviour model.
 */
export const GET = guarded('whatif.run', async (request: NextRequest) => {
  const buildingId = request.nextUrl.searchParams.get('buildingId');
  if (!buildingId) return bad('Missing required param: buildingId');
  try {
    return ok({ buildingId, simulations: await simulations().list(caller(), buildingId) });
  } catch (err) {
    return fail(err);
  }
});

/**
 * POST /api/simulations  { buildingId, name, description?, window, items } — saves a new simulation.
 *
 * → 201 { simulation: SimulationView } · 400 { error, issues } · 404 when the building has no behaviour model.
 */
export const POST = guarded('whatif.run', async (request: NextRequest) => {
  let body: unknown;
  try {
    body = await jsonBody(request);
    const input = SimulationCreateSchema.parse(body);
    return ok({ simulation: await simulations().create(caller(), input) }, 201);
  } catch (err) {
    return fail(err, body);
  }
});

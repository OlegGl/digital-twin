import type { NextRequest } from 'next/server';
import { guarded } from '@/lib/auth/route';
import { bad, caller, fail, ok } from '@/lib/simulations/http';
import { simulations } from '@/lib/simulations/server';

export const dynamic = 'force-dynamic';

/**
 * GET /api/simulations/catalog?buildingId=…  — what a simulation of this
 * building can include: equipment by system, sensors with their alarm limits,
 * utilities, controls with their ranges, design weather; with positions for
 * the 3D view. Read-only: it looks at the building configuration and nothing else.
 *
 * → SimulationCatalog · 404 when the building has no behaviour model.
 */
export const GET = guarded('whatif.run', async (request: NextRequest) => {
  const buildingId = request.nextUrl.searchParams.get('buildingId');
  if (!buildingId) return bad('Missing required param: buildingId');
  try {
    return ok(simulations().catalog(caller(), buildingId));
  } catch (err) {
    return fail(err);
  }
});

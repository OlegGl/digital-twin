import { NextRequest, NextResponse } from 'next/server';
import { guarded, ownsBundledBuildings } from '@/lib/auth/route';
import { z } from 'zod';
import { getBundledBuilding } from '@/lib/bundledBuildings';
import { hasPlantModel } from '@/lib/model/registry';
import { getRealWorldSite } from '@/lib/realworld/site';
import { fetchWeather } from '@/lib/realworld/sources';
import { DEFAULT_WHATIF_HOURS, MAX_WHATIF_HOURS, UnknownNodeError, WhatIfChangesSchema, WhatIfInputError, runWhatIf } from '@/lib/whatif';

export const dynamic = 'force-dynamic';

const BodySchema = z
  .object({
    buildingId: z.string().min(1),
    changes: WhatIfChangesSchema.optional(),
    hours: z.number().int().min(1).max(MAX_WHATIF_HOURS).optional(),
  })
  .strict();

/**
 * POST /api/whatif  { buildingId, changes?, hours? } — a hypothetical run of
 * the behaviour model against its baseline for the next `hours` (default 48):
 * both runs, their comparison, plain-language findings, the inputs with their
 * origins and the assumptions used.
 *
 * It is a calculation and nothing else: it reads the building configuration
 * and the cached public weather, and writes nothing — no alert, no database
 * row, no cookie, no simulator state. When the weather source does not answer,
 * the baseline's inputs are generated and the response says so.
 */
export const POST = guarded('whatif.run', async (request: NextRequest) => {
  let raw: unknown;
  try {
    raw = await request.json();
  } catch {
    return NextResponse.json({ error: 'The request body must be JSON' }, { status: 400 });
  }
  const parsed = BodySchema.safeParse(raw);
  if (!parsed.success) {
    return NextResponse.json(
      { error: 'Invalid what-if request', issues: parsed.error.issues.map((i) => ({ path: i.path.join('.'), message: i.message })) },
      { status: 400 },
    );
  }
  const { buildingId, changes, hours } = parsed.data;
  // Bundled buildings (the only ones with a behaviour model) belong to the demo tenant.
  const site = ownsBundledBuildings() && hasPlantModel(buildingId) ? getRealWorldSite(buildingId) : null;
  const building = getBundledBuilding(buildingId);
  if (!site || !building) {
    return NextResponse.json({ error: 'No behaviour model is configured for this building' }, { status: 404 });
  }
  const weather = await fetchWeather(site);
  try {
    const body = runWhatIf({ building, weather, nowMs: Date.now(), hours: hours ?? DEFAULT_WHATIF_HOURS, changes });
    return NextResponse.json(body, { headers: { 'Cache-Control': 'no-store' } });
  } catch (err) {
    if (err instanceof WhatIfInputError || err instanceof UnknownNodeError) {
      return NextResponse.json({ error: err.message }, { status: 400 });
    }
    throw err;
  }
});

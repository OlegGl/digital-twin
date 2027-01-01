import { NextRequest, NextResponse } from 'next/server';
import { guarded, ownsBundledBuildings } from '@/lib/auth/route';
import { getBundledBuilding } from '@/lib/bundledBuildings';
import { DEFAULT_MODEL_HOURS, MAX_MODEL_HOURS, hasPlantModel, runModel } from '@/lib/model';
import { getRealWorldSite } from '@/lib/realworld/site';
import { fetchEnergy, fetchWeather } from '@/lib/realworld/sources';

export const dynamic = 'force-dynamic';

/**
 * GET /api/model?buildingId=…&hours=… — the behaviour model of the plant for
 * `hours` before and after now (default 24): inputs with their origin, modelled
 * outputs, the assumptions and the check against the reported year.
 *
 * Weather and yearly energy come through the cached public-source fetchers.
 * When weather does not answer, every input is generated and the response says so.
 */
export const GET = guarded('view', async (request: NextRequest) => {
  const params = request.nextUrl.searchParams;
  const buildingId = params.get('buildingId');
  if (!buildingId) {
    return NextResponse.json({ error: 'Missing required param: buildingId' }, { status: 400 });
  }
  const rawHours = params.get('hours');
  const hours = rawHours === null ? DEFAULT_MODEL_HOURS : Number(rawHours);
  if (!Number.isInteger(hours) || hours < 1 || hours > MAX_MODEL_HOURS) {
    return NextResponse.json({ error: `hours must be a whole number from 1 to ${MAX_MODEL_HOURS}` }, { status: 400 });
  }
  // Bundled buildings (the only ones with a behaviour model) belong to the demo tenant.
  const site = ownsBundledBuildings() && hasPlantModel(buildingId) ? getRealWorldSite(buildingId) : null;
  const building = getBundledBuilding(buildingId);
  if (!site || !building) {
    return NextResponse.json({ error: 'No behaviour model is configured for this building' }, { status: 404 });
  }
  const [weather, energy] = await Promise.all([fetchWeather(site), fetchEnergy(site)]);
  const body = runModel({ building, weather, energy, nowMs: Date.now(), hours });
  return NextResponse.json(body, { headers: { 'Cache-Control': 'private, max-age=60' } });
});

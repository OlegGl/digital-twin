import { NextRequest, NextResponse } from 'next/server';
import { guarded, ownsBundledBuildings } from '@/lib/auth/route';
import { getBundledBuilding } from '@/lib/bundledBuildings';
import { getRealWorldSite } from '@/lib/realworld/site';
import { UnknownNodeError, dependentsOf, listEquipment } from '@/lib/whatif';

export const dynamic = 'force-dynamic';

/**
 * GET /api/whatif/dependencies?buildingId=…                      — the equipment that can be asked about, by system.
 * GET /api/whatif/dependencies?buildingId=…&nodeId=…[&units=n]   — what depends on that equipment, per the twin's drawing.
 *
 * Read-only: it looks at the building configuration and nothing else.
 */
export const GET = guarded('whatif.run', async (request: NextRequest) => {
  const params = request.nextUrl.searchParams;
  const buildingId = params.get('buildingId');
  if (!buildingId) {
    return NextResponse.json({ error: 'Missing required param: buildingId' }, { status: 400 });
  }
  const building = ownsBundledBuildings() && getRealWorldSite(buildingId) ? getBundledBuilding(buildingId) : null;
  if (!building) {
    return NextResponse.json({ error: 'No what-if model is configured for this building' }, { status: 404 });
  }
  const headers = { 'Cache-Control': 'private, max-age=300' };
  const nodeId = params.get('nodeId');
  if (!nodeId) {
    return NextResponse.json({ buildingId, equipment: listEquipment(building) }, { headers });
  }
  const rawUnits = params.get('units');
  const units = rawUnits === null ? undefined : Number(rawUnits);
  if (units !== undefined && (!Number.isInteger(units) || units < 1)) {
    return NextResponse.json({ error: 'units must be a whole number of at least 1' }, { status: 400 });
  }
  try {
    return NextResponse.json(dependentsOf(building, nodeId, units), { headers });
  } catch (err) {
    if (err instanceof UnknownNodeError) return NextResponse.json({ error: err.message }, { status: 404 });
    throw err;
  }
});

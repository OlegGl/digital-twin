import { NextResponse } from 'next/server';
import { currentSession, guarded } from '@/lib/auth/route';
import { recordAudit, toErrorResponse } from '@/lib/platform/server';
import { BuildingConfigSchema } from '@/lib/buildingSchema';
import { listBuildings, saveBuildingConfig } from '@/lib/dbQueries';

// GET /api/buildings — list all buildings
export const GET = guarded('view', async () => {
  try {
    const buildings = await listBuildings();
    return NextResponse.json(buildings);
  } catch (err) {
    console.error('GET /api/buildings error:', err);
    return NextResponse.json({ error: 'Failed to list buildings' }, { status: 500 });
  }
});

// POST /api/buildings — create a new building
export const POST = guarded('buildings.edit', async (request: Request) => {
  try {
    const body = await request.json();
    const config = BuildingConfigSchema.parse(body);
    await saveBuildingConfig(config);
    await recordAudit({ session: currentSession(), action: 'building.create', target: { type: 'building', id: config.id }, buildingId: config.id, detail: { name: config.name } });
    return NextResponse.json(config, { status: 201 });
  } catch (err) {
    const known = toErrorResponse(err);
    if (known) return known;
    const message = err instanceof Error ? err.message : 'Invalid data';
    return NextResponse.json({ error: message }, { status: 400 });
  }
});

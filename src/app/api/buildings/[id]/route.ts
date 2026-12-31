import { NextResponse } from 'next/server';
import { currentSession, guarded, ownsBundledBuildings } from '@/lib/auth/route';
import { recordAudit, toErrorResponse } from '@/lib/platform/server';
import { BuildingConfigSchema } from '@/lib/buildingSchema';
import { getBuildingById, saveBuildingConfig, deleteBuilding } from '@/lib/dbQueries';
import { getBundledBuilding } from '@/lib/bundledBuildings';

// GET /api/buildings/[id]
export const GET = guarded('view', async (
  _request: Request,
  { params }: { params: Promise<{ id: string }> },
) => {
  const { id } = await params;
  try {
    const config = await getBuildingById(id);
    if (!config) {
      return NextResponse.json({ error: 'Not found' }, { status: 404 });
    }
    return NextResponse.json(config);
  } catch (err) {
    console.error(`GET /api/buildings/${id} error:`, err);
    return NextResponse.json({ error: 'Failed to load building' }, { status: 500 });
  }
});

// PUT /api/buildings/[id]
export const PUT = guarded('buildings.edit', async (
  request: Request,
  { params }: { params: Promise<{ id: string }> },
) => {
  const { id } = await params;
  try {
    const body = await request.json();
    const config = BuildingConfigSchema.parse({ ...body, id, updatedAt: new Date().toISOString() });
    await saveBuildingConfig(config);
    await recordAudit({ session: currentSession(), action: 'building.update', target: { type: 'building', id }, buildingId: id, detail: { name: config.name } });
    return NextResponse.json(config);
  } catch (err) {
    const known = toErrorResponse(err);
    if (known) return known;
    const message = err instanceof Error ? err.message : 'Invalid data';
    return NextResponse.json({ error: message }, { status: 400 });
  }
});

// DELETE /api/buildings/[id]
export const DELETE = guarded('buildings.edit', async (
  _request: Request,
  { params }: { params: Promise<{ id: string }> },
) => {
  const { id } = await params;
  try {
    await deleteBuilding(id);
    await recordAudit({ session: currentSession(), action: 'building.delete', target: { type: 'building', id }, buildingId: id });
    // A built-in demo cannot be removed: without a saved copy the bundled one is served again.
    if (ownsBundledBuildings() && getBundledBuilding(id)) {
      return NextResponse.json({ ok: true, reset: true, message: 'Built-in demo building: saved changes were removed and it was reset to its original version.' });
    }
    return NextResponse.json({ ok: true });
  } catch (err) {
    console.error(`DELETE /api/buildings/${id} error:`, err);
    return NextResponse.json({ error: 'Failed to delete' }, { status: 500 });
  }
});

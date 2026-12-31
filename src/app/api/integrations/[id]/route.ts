import type { NextRequest } from 'next/server';
import { recordAudit } from '@/lib/platform/server';
import { fail, integrationsAdmin, ok, readJson } from '@/lib/integrations/api';
import { integrations } from '@/lib/integrations/service';
import { forgetGeneratedSensors } from '@/lib/integrations/testOrigin';

type Context = { params: Promise<{ id: string }> };

// GET /api/integrations/[id]
export async function GET(request: NextRequest, { params }: Context) {
  try {
    const { scope } = await integrationsAdmin(request);
    return ok({ integration: await integrations.get(scope, (await params).id) });
  } catch (err) {
    return fail(err, 'GET /api/integrations/[id]');
  }
}

// PATCH /api/integrations/[id] — { name?, expectedCadenceSeconds?, config?, enabled? }
export async function PATCH(request: NextRequest, { params }: Context) {
  try {
    const { session, scope } = await integrationsAdmin(request);
    const { id } = await params;
    const { integration, changed } = await integrations.update(scope, id, await readJson(request));
    if (changed.length > 0) {
      const toggled = changed.includes('enabled') ? 'integration.enable' : changed.includes('disabled') ? 'integration.disable' : null;
      await recordAudit({
        session,
        action: toggled ?? 'integration.update',
        target: { type: 'integration', id },
        buildingId: integration.buildingId,
        detail: { name: integration.name, changed },
      });
    }
    return ok({ integration });
  } catch (err) {
    return fail(err, 'PATCH /api/integrations/[id]');
  }
}

// DELETE /api/integrations/[id] — removes the integration, its points, and any test readings its simulator left.
export async function DELETE(request: NextRequest, { params }: Context) {
  try {
    const { session, scope } = await integrationsAdmin(request);
    const { id } = await params;
    const removed = await integrations.remove(scope, id);
    forgetGeneratedSensors(removed.integration.buildingId);
    await recordAudit({
      session,
      action: 'integration.delete',
      target: { type: 'integration', id },
      buildingId: removed.integration.buildingId,
      detail: { kind: removed.integration.kind, name: removed.integration.name, releasedSensors: removed.releasedSensorIds.length },
    });
    return ok({ deleted: true });
  } catch (err) {
    return fail(err, 'DELETE /api/integrations/[id]');
  }
}

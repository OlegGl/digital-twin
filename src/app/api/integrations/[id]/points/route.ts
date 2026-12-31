import type { NextRequest } from 'next/server';
import { recordAudit } from '@/lib/platform/server';
import { fail, integrationsAdmin, ok, readJson } from '@/lib/integrations/api';
import { integrations } from '@/lib/integrations/service';
import { forgetGeneratedSensors } from '@/lib/integrations/testOrigin';

type Context = { params: Promise<{ id: string }> };

// GET /api/integrations/[id]/points → the integration and every device / point name it has delivered.
export async function GET(request: NextRequest, { params }: Context) {
  try {
    const { scope } = await integrationsAdmin(request);
    return ok({ generatedAt: new Date().toISOString(), ...(await integrations.points(scope, (await params).id)) });
  } catch (err) {
    return fail(err, 'GET /api/integrations/[id]/points');
  }
}

// PUT /api/integrations/[id]/points — { pointKey, sensorId | null, conversion?, scale?, shift? } → map or unmap one point.
export async function PUT(request: NextRequest, { params }: Context) {
  try {
    const { session, scope } = await integrationsAdmin(request);
    const { id } = await params;
    const result = await integrations.mapPoint(scope, id, await readJson(request), session.user.name);
    forgetGeneratedSensors();
    await recordAudit({
      session,
      action: result.point.sensorId ? 'integration.map_point' : 'integration.unmap_point',
      target: { type: 'integration', id },
      buildingId: result.point.buildingId,
      detail: {
        pointKey: result.point.pointKey,
        sensorId: result.point.sensorId,
        previousSensorId: result.previousSensorId,
        conversion: result.point.conversion,
        scale: result.point.scale,
        shift: result.point.shift,
      },
    });
    return ok(result);
  } catch (err) {
    return fail(err, 'PUT /api/integrations/[id]/points');
  }
}

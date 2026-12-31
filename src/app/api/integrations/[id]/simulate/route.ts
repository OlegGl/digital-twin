import type { NextRequest } from 'next/server';
import { recordAudit } from '@/lib/platform/server';
import { fail, integrationsAdmin, ok } from '@/lib/integrations/api';
import { integrations } from '@/lib/integrations/service';
import { forgetGeneratedSensors } from '@/lib/integrations/testOrigin';

type Context = { params: Promise<{ id: string }> };

// POST /api/integrations/[id]/simulate → demo only: generated device traffic through the real endpoint logic (marked test data).
export async function POST(request: NextRequest, { params }: Context) {
  try {
    const { session, scope } = await integrationsAdmin(request);
    const { id } = await params;
    const result = await integrations.simulate(scope, id);
    forgetGeneratedSensors();
    await recordAudit({
      session,
      action: 'integration.simulate_traffic',
      target: { type: 'integration', id },
      detail: { messages: result.messages, written: result.written, unmapped: result.unmapped },
    });
    return ok(result);
  } catch (err) {
    return fail(err, 'POST /api/integrations/[id]/simulate');
  }
}

// DELETE /api/integrations/[id]/simulate → remove the generated points and their test readings.
export async function DELETE(request: NextRequest, { params }: Context) {
  try {
    const { session, scope } = await integrationsAdmin(request);
    const { id } = await params;
    const result = await integrations.clearTestData(scope, id);
    forgetGeneratedSensors();
    await recordAudit({
      session,
      action: 'integration.clear_test_data',
      target: { type: 'integration', id },
      detail: { points: result.points, releasedSensors: result.releasedSensorIds.length },
    });
    return ok(result);
  } catch (err) {
    return fail(err, 'DELETE /api/integrations/[id]/simulate');
  }
}

import type { NextRequest } from 'next/server';
import { recordAudit } from '@/lib/platform/server';
import { fail, integrationsAdmin, ok } from '@/lib/integrations/api';
import { integrations } from '@/lib/integrations/service';

// POST /api/integrations/[id]/token → rotate the inbound token. The new token is in this response and nowhere else.
export async function POST(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  try {
    const { session, scope } = await integrationsAdmin(request);
    const { id } = await params;
    const rotated = await integrations.rotateToken(scope, id);
    await recordAudit({
      session,
      action: 'integration.rotate_token',
      target: { type: 'integration', id },
      buildingId: rotated.integration.buildingId,
      detail: { name: rotated.integration.name },
    });
    return ok(rotated);
  } catch (err) {
    return fail(err, 'POST /api/integrations/[id]/token');
  }
}

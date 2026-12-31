import type { NextRequest } from 'next/server';
import { recordAudit } from '@/lib/platform/server';
import { fail, integrationsAdmin, ok } from '@/lib/integrations/api';
import { integrations } from '@/lib/integrations/service';

// POST /api/integrations/[id]/test → "send test message": a sample delivery through the real endpoint logic, as a dry run.
export async function POST(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  try {
    const { session, scope } = await integrationsAdmin(request);
    const { id } = await params;
    const result = await integrations.sendTest(scope, id);
    await recordAudit({ session, action: 'integration.test', target: { type: 'integration', id }, detail: { ok: result.ok } });
    return ok(result);
  } catch (err) {
    return fail(err, 'POST /api/integrations/[id]/test');
  }
}

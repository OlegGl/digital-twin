import type { NextRequest } from 'next/server';
import { recordAudit } from '@/lib/platform/server';
import { fail, integrationsAdmin, ok, readJson } from '@/lib/integrations/api';
import { CONNECTORS, CONNECTOR_KINDS, connectorInfo } from '@/lib/integrations/connectors';
import { canEncryptSecrets } from '@/lib/integrations/secrets';
import { integrations } from '@/lib/integrations/service';

export const dynamic = 'force-dynamic';

// GET /api/integrations → every integration of the tenant with its health, and the connector definitions.
export async function GET(request: NextRequest) {
  try {
    const { scope } = await integrationsAdmin(request);
    return ok({
      generatedAt: new Date().toISOString(),
      integrations: await integrations.list(scope),
      connectors: CONNECTOR_KINDS.map((k) => connectorInfo(CONNECTORS[k])),
      canStoreCredentials: canEncryptSecrets(),
    });
  } catch (err) {
    return fail(err, 'GET /api/integrations');
  }
}

// POST /api/integrations → create. A push integration's inbound token is in this response and nowhere else, ever.
export async function POST(request: NextRequest) {
  try {
    const { session, scope } = await integrationsAdmin(request);
    const created = await integrations.create(scope, await readJson(request));
    await recordAudit({
      session,
      action: 'integration.create',
      target: { type: 'integration', id: created.integration.id },
      buildingId: created.integration.buildingId,
      detail: { kind: created.integration.kind, name: created.integration.name, expectedCadenceSeconds: created.integration.expectedCadenceSeconds },
    });
    return ok(created, 201);
  } catch (err) {
    return fail(err, 'POST /api/integrations');
  }
}

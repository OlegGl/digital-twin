import type { NextRequest } from 'next/server';
import { handleInboundRequest } from '@/lib/integrations/inbound';
import { integrationStore } from '@/lib/integrations/service';

export const dynamic = 'force-dynamic';

/**
 * POST /api/ingest/lorawan/[integrationId] — one LoRaWAN uplink in The Things Stack v3 webhook format (see src/lib/integrations/lorawan.ts).
 *
 * A machine endpoint: authenticated by the integration's inbound token
 * (`Authorization: Bearer <token>` or `X-Ingest-Token: <token>`), never by a
 * session. 401 wrong or missing token · 403 integration disabled · 422 not the
 * expected format · 200 with what was written, what is unmapped and what was rejected.
 */
export async function POST(request: NextRequest, { params }: { params: Promise<{ integrationId: string }> }) {
  return handleInboundRequest(integrationStore, 'lorawan-webhook', (await params).integrationId, request);
}

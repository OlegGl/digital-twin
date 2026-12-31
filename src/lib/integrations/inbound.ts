/**
 * The endpoint logic of the two machine endpoints, apart from HTTP plumbing —
 * so the admin's "send test message" and "simulate device traffic" run the
 * very same code as a real delivery.
 */
import type { Integration } from '@/lib/platform';
import { decodeGatewayBatch } from './gateway';
import { IngestError, authenticateIngest, ingestSamples, type IngestOptions, type IngestResult } from './ingest';
import { decodeTtsUplink } from './lorawan';
import { presentedToken } from './secrets';
import type { IntegrationStore } from './store';

export const MAX_BODY_BYTES = 1_000_000;

export interface InboundOutcome extends IngestResult {
  ok: true;
  integrationId: string;
  /** The device (LoRaWAN) or gateway the delivery came from. */
  device: string | null;
  /** Why nothing was stored, when the delivery carried no usable values. */
  note: string | null;
  /** Payload fields that are not numbers (reported, not stored). */
  ignoredFields: string[];
}

type Store = Pick<IntegrationStore, 'getPoints' | 'commitDelivery'>;

const text = (v: unknown): string | null => (typeof v === 'string' && v.trim() ? v.trim() : null);

/** One LoRaWAN uplink (The Things Stack v3 format) for an already authenticated integration. */
export async function handleLorawanUplink(store: Store, integration: Integration, body: unknown, options: IngestOptions = {}): Promise<InboundOutcome> {
  const uplink = decodeTtsUplink(body, options.now);
  const expectedApp = text(integration.config.applicationId);
  if (expectedApp && uplink.applicationId !== expectedApp) {
    throw new IngestError('The uplink belongs to another application than this integration accepts', 403, 'wrong-application');
  }
  const result = await ingestSamples(store, integration, uplink.samples, { ...options, generated: options.generated || uplink.simulated });
  return { ok: true, integrationId: integration.id, device: uplink.device, note: uplink.note, ignoredFields: uplink.ignoredFields, ...result };
}

/** One edge-gateway batch for an already authenticated integration. */
export async function handleGatewayBatch(store: Store, integration: Integration, body: unknown, options: IngestOptions = {}): Promise<InboundOutcome> {
  const batch = decodeGatewayBatch(body);
  const expectedGateway = text(integration.config.gatewayId);
  if (expectedGateway && batch.gatewayId !== expectedGateway) {
    throw new IngestError('The batch comes from another gateway than this integration accepts', 403, 'wrong-gateway');
  }
  const result = await ingestSamples(store, integration, batch.samples, { ...options, generated: options.generated || batch.simulated });
  return { ok: true, integrationId: integration.id, device: batch.gatewayId, note: null, ignoredFields: [], ...result };
}

export const INBOUND_HANDLERS = {
  'lorawan-webhook': handleLorawanUplink,
  'edge-gateway': handleGatewayBatch,
} as const;
export type InboundKind = keyof typeof INBOUND_HANDLERS;

const json = (body: unknown, status: number) =>
  Response.json(body, { status, headers: { 'Cache-Control': 'no-store' } });

/**
 * A machine request end to end: token → integration → body → handler.
 * Never authenticated by session: the token is the credential.
 */
export async function handleInboundRequest(
  store: Pick<IntegrationStore, 'findIntegration' | 'getPoints' | 'commitDelivery'>,
  kind: InboundKind,
  integrationId: string,
  request: Request,
): Promise<Response> {
  try {
    const integration = await authenticateIngest(store, integrationId, presentedToken(request.headers), kind);
    const declared = Number(request.headers.get('content-length') ?? 0);
    if (declared > MAX_BODY_BYTES) return json({ error: 'Request body too large', code: 'too-large' }, 413);
    const raw = await request.text();
    if (raw.length > MAX_BODY_BYTES) return json({ error: 'Request body too large', code: 'too-large' }, 413);
    let body: unknown;
    try {
      body = JSON.parse(raw);
    } catch {
      return json({ error: 'The body is not valid JSON', code: 'bad-json' }, 400);
    }
    const outcome = await INBOUND_HANDLERS[kind](store, integration, body);
    // The stored readings are not echoed back to the device side.
    const { readings: _readings, ...rest } = outcome;
    void _readings;
    return json(rest, 200);
  } catch (err) {
    const status = (err as { status?: unknown })?.status;
    if (err instanceof Error && typeof status === 'number' && status >= 400 && status < 500) {
      return json({ error: err.message, code: (err as { code?: string }).code ?? 'rejected' }, status);
    }
    console.error(`ingest (${kind}) failed:`, err);
    return json({ error: 'Internal server error' }, 500);
  }
}

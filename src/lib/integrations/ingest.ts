/**
 * The inbound path shared by the LoRaWAN webhook and the edge-gateway
 * endpoint: authenticate by the integration's token, validate the samples,
 * look up the point mapping, convert units, write readings idempotently into
 * `sensor_readings` (the same table `POST /api/ingest` writes), and keep track
 * of every point seen. Storage is injected, so this runs unchanged in tests.
 */
import type { Integration } from '@/lib/platform';
import { convertValue } from './conversions';
import { verifyInboundToken } from './secrets';
import { SIMULATED_QUALITY, type IntegrationStore, type PointRecord, type Reading, type SeenPoint } from './store';

/** One value of one point, as decoded from a delivery. */
export interface Sample {
  pointKey: string;
  device: string;
  field: string;
  value: number;
  /** Sample time: ISO string or epoch milliseconds. */
  time: string | number;
  unit?: string | null;
  quality?: string | null;
}

export interface IngestOptions {
  /** The delivery is generated (simulated) traffic: its points are marked and its readings carry `quality = 'simulated'`. */
  generated?: boolean;
  /** Decode, map and convert, but store nothing (the admin's "send test message"). */
  dryRun?: boolean;
  now?: number;
  /** Messages this delivery stands for in the counters (one webhook call = 1). */
  messages?: number;
}

export interface RejectedSample {
  index: number;
  pointKey: string;
  reason: 'not-a-number' | 'bad-time' | 'time-in-future' | 'missing-name';
}

export interface IngestResult {
  /** Samples in the delivery. */
  received: number;
  /** Samples that were valid. */
  accepted: number;
  /** Valid samples of mapped points. */
  mapped: number;
  /** Readings newly written (0 on a dry run). */
  written: number;
  /** Readings that were already stored for the same sensor and time. */
  duplicates: number;
  /** Valid samples of points that are not mapped to a sensor — kept as "seen", never written, never dropped silently. */
  unmapped: number;
  unmappedPoints: string[];
  rejected: RejectedSample[];
  generated: boolean;
  dryRun: boolean;
  /** What was (or, on a dry run, would be) written. */
  readings: Reading[];
}

/** A sample may be stamped this far ahead of our clock (gateway clocks drift); further ahead is refused. */
export const MAX_FUTURE_MS = 10 * 60_000;
export const MAX_SAMPLES_PER_DELIVERY = 5000;
/** Anything stamped earlier is not a sample time (most likely epoch seconds sent where milliseconds are expected). */
export const MIN_SAMPLE_TIME = Date.UTC(2000, 0, 1);
const QUALITIES = new Set(['good', 'uncertain', 'bad']);

export class IngestError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly code: string,
  ) {
    super(message);
    this.name = 'IngestError';
  }
}

/**
 * The integration a machine request may post to.
 *   401 — unknown integration, no token, or wrong token (indistinguishable on purpose);
 *   400 — the integration is of another kind than this endpoint serves;
 *   403 — the integration is disabled.
 */
export async function authenticateIngest(
  store: Pick<IntegrationStore, 'findIntegration'>,
  integrationId: string,
  token: string | null,
  kind: string,
): Promise<Integration> {
  const integration = integrationId ? await store.findIntegration(integrationId) : null;
  const ok = verifyInboundToken(token, integration?.secretRef ?? null);
  if (!integration || !ok) throw new IngestError('Unauthorized', 401, 'unauthorized');
  if (integration.kind !== kind) throw new IngestError(`This endpoint does not serve "${integration.kind}" integrations`, 400, 'wrong-endpoint');
  if (integration.status === 'disabled') throw new IngestError('This integration is disabled', 403, 'integration-disabled');
  return integration;
}

function sampleTime(time: string | number): number {
  if (typeof time === 'number') return time;
  if (typeof time !== 'string' || time.trim() === '') return NaN;
  return Date.parse(time);
}

/** Validates, maps, converts and (unless `dryRun`) stores one delivery. */
export async function ingestSamples(
  store: Pick<IntegrationStore, 'getPoints' | 'commitDelivery'>,
  integration: Pick<Integration, 'id' | 'tenantId'>,
  samples: Sample[],
  options: IngestOptions = {},
): Promise<IngestResult> {
  const now = options.now ?? Date.now();
  const generated = options.generated === true;
  const dryRun = options.dryRun === true;
  const rejected: RejectedSample[] = [];
  const valid: Array<Sample & { at: number }> = [];

  samples.forEach((s, index) => {
    const at = sampleTime(s.time);
    if (!s.pointKey) rejected.push({ index, pointKey: '', reason: 'missing-name' });
    else if (typeof s.value !== 'number' || !Number.isFinite(s.value)) rejected.push({ index, pointKey: s.pointKey, reason: 'not-a-number' });
    else if (!Number.isFinite(at) || at < MIN_SAMPLE_TIME) rejected.push({ index, pointKey: s.pointKey, reason: 'bad-time' });
    else if (at > now + MAX_FUTURE_MS) rejected.push({ index, pointKey: s.pointKey, reason: 'time-in-future' });
    else valid.push({ ...s, at });
  });

  const keys = [...new Set(valid.map((s) => s.pointKey))];
  const known = new Map<string, PointRecord>();
  if (keys.length > 0) for (const p of await store.getPoints(integration.id, keys)) known.set(p.pointKey, p);

  const seen = new Map<string, SeenPoint>();
  // One reading per sensor and time: within a delivery the later sample wins.
  const readings = new Map<string, Reading>();
  const unmappedPoints = new Set<string>();
  let mapped = 0;
  let unmapped = 0;

  for (const s of valid) {
    const time = new Date(s.at).toISOString();
    const prior = seen.get(s.pointKey);
    if (!prior) seen.set(s.pointKey, { pointKey: s.pointKey, device: s.device, field: s.field, time, value: s.value, unit: s.unit ?? null, count: 1, generated });
    else {
      prior.count++;
      if (s.at >= Date.parse(prior.time)) Object.assign(prior, { time, value: s.value, unit: s.unit ?? null });
    }
    const point = known.get(s.pointKey);
    if (!point?.sensorId) {
      unmapped++;
      unmappedPoints.add(s.pointKey);
      continue;
    }
    mapped++;
    readings.set(`${point.sensorId}\u0000${s.at}`, {
      sensorId: point.sensorId,
      time,
      value: convertValue(s.value, point.scale, point.shift),
      unit: point.unit || s.unit || 'unknown',
      // Generated traffic is marked on every reading it writes; a point that ever carried it keeps the mark.
      quality: generated || point.generated ? SIMULATED_QUALITY : s.quality && QUALITIES.has(s.quality) ? s.quality : 'good',
    });
  }

  const toWrite = [...readings.values()];
  let written = 0;
  if (!dryRun) {
    const result = await store.commitDelivery({
      integrationId: integration.id,
      tenantId: integration.tenantId,
      at: new Date(now).toISOString(),
      readings: toWrite,
      seen: [...seen.values()],
      counters: { messages: options.messages ?? 1, readings: toWrite.length, rejected: rejected.length },
      received: true,
    });
    written = result.inserted;
  }

  return {
    received: samples.length,
    accepted: valid.length,
    mapped,
    written,
    duplicates: dryRun ? 0 : mapped - written,
    unmapped,
    unmappedPoints: [...unmappedPoints].slice(0, 50),
    rejected: rejected.slice(0, 50),
    generated,
    dryRun,
    readings: toWrite.slice(0, 50),
  };
}

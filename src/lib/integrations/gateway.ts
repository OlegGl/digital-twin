/**
 * Batches posted by the edge gateway in the building (it reads the existing
 * BACnet / Modbus points and forwards them over HTTPS). Pure.
 *
 *   {
 *     "gateway_id": "gw-westlake-01",            optional; checked against the integration's `gatewayId` when one is set
 *     "sent_at": "2026-05-01T12:05:03Z",         optional, informational
 *     "simulated": false,                        optional; true marks the batch as generated test data
 *     "points": [
 *       { "name": "AHU-1/SupplyAirTemp", "value": 55.4, "time": "2026-05-01T12:00:00Z", "unit": "degF", "quality": "good" },
 *       { "name": "MainMeter/kW",        "value": 412,  "time": 1777636800000 }
 *     ]
 *   }
 *
 * `name` is the point's name at the gateway — the key it is mapped by.
 * `time` is the sample time as the gateway took it (ISO 8601 with offset, or
 * epoch milliseconds); samples may arrive late, out of order or twice.
 * `value` is a number, or a boolean (stored as 1 / 0).
 */
import { z } from 'zod';
import { MAX_SAMPLES_PER_DELIVERY, type Sample } from './ingest';

export const GatewayBatchSchema = z
  .object({
    gateway_id: z.string().max(200).optional(),
    sent_at: z.string().optional(),
    simulated: z.boolean().optional(),
    points: z
      .array(
        z
          .object({
            name: z.string().max(300),
            value: z.union([z.number(), z.boolean()]),
            time: z.union([z.string(), z.number()]),
            unit: z.string().max(40).nullable().optional(),
            quality: z.string().max(20).nullable().optional(),
          })
          .loose(),
      )
      .min(1)
      .max(MAX_SAMPLES_PER_DELIVERY),
  })
  .loose();
export type GatewayBatch = z.infer<typeof GatewayBatchSchema>;

export class BatchFormatError extends Error {
  readonly status = 422;
  readonly code = 'bad-batch';
  constructor(message: string) {
    super(message);
    this.name = 'BatchFormatError';
  }
}

export interface DecodedBatch {
  gatewayId: string | null;
  simulated: boolean;
  samples: Sample[];
}

export function decodeGatewayBatch(body: unknown): DecodedBatch {
  const parsed = GatewayBatchSchema.safeParse(body);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    throw new BatchFormatError(`Not a gateway batch: ${issue ? `${issue.path.join('.') || 'body'} — ${issue.message}` : 'invalid body'}`);
  }
  const gatewayId = parsed.data.gateway_id?.trim() || null;
  return {
    gatewayId,
    simulated: parsed.data.simulated === true,
    samples: parsed.data.points.map((p) => ({
      pointKey: p.name.trim(),
      device: gatewayId ?? '',
      field: p.name.trim(),
      value: typeof p.value === 'boolean' ? (p.value ? 1 : 0) : p.value,
      time: p.time,
      unit: p.unit ?? null,
      quality: p.quality ?? null,
    })),
  };
}

/**
 * LoRaWAN uplinks as a network server forwards them by HTTPS webhook.
 * Implemented format: The Things Stack v3 "uplink message" webhook (JSON).
 * Pure.
 *
 * Fields used (everything else is ignored):
 *
 *   end_device_ids.dev_eui                       device EUI — the device's identity (falls back to device_id)
 *   end_device_ids.device_id                     the name given to the device in the network server
 *   end_device_ids.application_ids.application_id  checked against the integration's `applicationId`, when one is set
 *   uplink_message.decoded_payload               object of decoded fields; each numeric or boolean field is one point
 *   uplink_message.received_at | received_at     sample time (the network server's receive time)
 *   uplink_message.f_port, f_cnt                 reported back, not stored
 *   simulated                                    true for an uplink simulated in the network server's console —
 *                                                and for the twin's own "simulate device traffic": test data
 *
 * A point is `<DEV_EUI>:<field>` — e.g. `A84041FFFF000002:temperature_c`.
 * Booleans become 1 / 0; a nested object is flattened one level (`a.b`).
 * The payload must be decoded by the network server (a payload formatter):
 * the raw `frm_payload` bytes are not interpreted here.
 */
import { z } from 'zod';
import type { Sample } from './ingest';

export const TtsUplinkSchema = z
  .object({
    end_device_ids: z
      .object({
        device_id: z.string().max(200).optional(),
        dev_eui: z.string().max(32).optional(),
        application_ids: z.object({ application_id: z.string().max(200).optional() }).loose().optional(),
      })
      .loose(),
    received_at: z.string().optional(),
    uplink_message: z
      .object({
        f_port: z.number().optional(),
        f_cnt: z.number().optional(),
        decoded_payload: z.record(z.string(), z.unknown()).nullable().optional(),
        received_at: z.string().optional(),
      })
      .loose()
      .optional(),
    simulated: z.boolean().optional(),
  })
  .loose();
export type TtsUplink = z.infer<typeof TtsUplinkSchema>;

export interface DecodedUplink {
  device: string;
  deviceId: string | null;
  applicationId: string | null;
  fPort: number | null;
  fCnt: number | null;
  /** True when the network server (or the twin's simulator) marked the uplink as simulated. */
  simulated: boolean;
  samples: Sample[];
  /** Payload fields that are not numbers or booleans (text, arrays) — reported, not stored. */
  ignoredFields: string[];
  /** Why there are no samples, when there are none. */
  note: string | null;
}

export class UplinkFormatError extends Error {
  readonly status = 422;
  readonly code = 'bad-uplink';
  constructor(message: string) {
    super(message);
    this.name = 'UplinkFormatError';
  }
}

const MAX_FIELDS = 64;

function numeric(v: unknown): number | null {
  if (typeof v === 'number') return Number.isFinite(v) ? v : null;
  if (typeof v === 'boolean') return v ? 1 : 0;
  return null;
}

/** Decodes one uplink into samples. Throws `UplinkFormatError` when the body is not an uplink. */
export function decodeTtsUplink(body: unknown, now: number = Date.now()): DecodedUplink {
  const parsed = TtsUplinkSchema.safeParse(body);
  if (!parsed.success) throw new UplinkFormatError('Not a The Things Stack uplink message: end_device_ids is missing');
  const up = parsed.data;
  const eui = up.end_device_ids.dev_eui?.trim().toUpperCase();
  const deviceId = up.end_device_ids.device_id?.trim() || null;
  const device = eui && /^[0-9A-F]{16}$/.test(eui) ? eui : deviceId;
  if (!device) throw new UplinkFormatError('The uplink names no device (end_device_ids.dev_eui or device_id)');

  const base = {
    device,
    deviceId,
    applicationId: up.end_device_ids.application_ids?.application_id ?? null,
    fPort: up.uplink_message?.f_port ?? null,
    fCnt: up.uplink_message?.f_cnt ?? null,
    simulated: up.simulated === true,
  };
  const payload = up.uplink_message?.decoded_payload;
  if (!up.uplink_message) return { ...base, samples: [], ignoredFields: [], note: 'Not an uplink message (no uplink_message) — nothing to store' };
  if (!payload || typeof payload !== 'object') {
    return { ...base, samples: [], ignoredFields: [], note: 'No decoded_payload: add a payload formatter for this device in the network server' };
  }

  const stamp = up.uplink_message.received_at ?? up.received_at;
  const time = stamp && Number.isFinite(Date.parse(stamp)) ? stamp : new Date(now).toISOString();
  const samples: Sample[] = [];
  const ignoredFields: string[] = [];
  const add = (field: string, v: unknown) => {
    const n = numeric(v);
    if (n === null) ignoredFields.push(field);
    else if (samples.length < MAX_FIELDS) samples.push({ pointKey: `${device}:${field}`, device, field, value: n, time });
  };
  for (const [field, v] of Object.entries(payload)) {
    if (v && typeof v === 'object' && !Array.isArray(v)) {
      for (const [inner, w] of Object.entries(v as Record<string, unknown>)) add(`${field}.${inner}`, w);
    } else add(field, v);
  }
  return { ...base, samples, ignoredFields, note: samples.length === 0 ? 'The decoded payload has no numeric fields' : null };
}

/**
 * Demo traffic: generated deliveries for a few made-up devices, in exactly the
 * format the real endpoints accept, so the Integrations screen and a mapped
 * sensor come alive without hardware. Pure.
 *
 * Every generated delivery carries `simulated: true` — the same flag The
 * Things Stack sets on an uplink simulated from its console. The ingest path
 * marks the points it touches as generated and writes their readings with
 * `quality = 'simulated'`, so the twin shows them as TEST data (violet flask),
 * never as real.
 */
import type { GatewayBatch } from './gateway';
import type { TtsUplink } from './lorawan';

const STEP_MS = 5 * 60_000;
const round = (v: number, digits = 1) => Math.round(v * 10 ** digits) / 10 ** digits;
/** A slow, repeatable wave: the same time always gives the same value. */
const wave = (t: number, periodMin: number, phase = 0) => Math.sin((t / 60_000 / periodMin) * 2 * Math.PI + phase);

export interface DemoDevice {
  devEui: string;
  deviceId: string;
  label: string;
  payload(t: number): Record<string, number | boolean>;
}

/** Three typical LoRaWAN building sensors. The EUIs are made up. */
export const DEMO_DEVICES: readonly DemoDevice[] = [
  {
    devEui: 'A84041FFFF000001',
    deviceId: 'demo-leak-detector',
    label: 'Leak detector',
    payload: (t) => ({ leak: false, battery_v: round(3.6 + 0.02 * wave(t, 720), 2) }),
  },
  {
    devEui: 'A84041FFFF000002',
    deviceId: 'demo-room-temperature',
    label: 'Room temperature',
    payload: (t) => ({ temperature_c: round(21.5 + 0.6 * wave(t, 180)), humidity_pct: round(44 + 3 * wave(t, 240, 1)) }),
  },
  {
    devEui: 'A84041FFFF000003',
    deviceId: 'demo-door-contact',
    label: 'Door contact',
    payload: (t) => ({ door_open: wave(t, 35) > 0.8, open_count: Math.floor(t / (35 * 60_000)) % 1000 }),
  },
];

export const DEMO_APPLICATION_ID = 'demo-devices';

/** One uplink of a demo device at time `t`, in The Things Stack v3 webhook format. */
export function demoUplink(device: DemoDevice, t: number, applicationId: string = DEMO_APPLICATION_ID): TtsUplink {
  const at = new Date(t).toISOString();
  return {
    end_device_ids: {
      device_id: device.deviceId,
      application_ids: { application_id: applicationId },
      dev_eui: device.devEui,
    },
    received_at: at,
    uplink_message: {
      f_port: 1,
      f_cnt: Math.floor(t / STEP_MS) % 65536,
      decoded_payload: device.payload(t),
      received_at: at,
    },
    simulated: true,
  };
}

/**
 * The uplinks one press of "Simulate device traffic" sends: for every demo
 * device the last `steps` samples on the 5-minute grid and one at `now`.
 * Pressing again re-sends the grid samples (stored once) and adds a new one.
 */
export function demoUplinks(now: number, applicationId?: string, steps = 3): TtsUplink[] {
  const grid = Math.floor(now / STEP_MS) * STEP_MS;
  const times: number[] = [];
  for (let k = steps - 1; k >= 0; k--) times.push(grid - k * STEP_MS);
  if (now > grid) times.push(now);
  return times.flatMap((t) => DEMO_DEVICES.map((d) => demoUplink(d, t, applicationId)));
}

export const DEMO_GATEWAY_POINTS: ReadonlyArray<{ name: string; unit: string; value(t: number): number }> = [
  { name: 'AHU-1/SupplyAirTemp', unit: 'degF', value: (t) => round(55.5 + 1.2 * wave(t, 120)) },
  { name: 'CHW/SupplyTemp', unit: 'degF', value: (t) => round(44.2 + 0.5 * wave(t, 200, 2)) },
  { name: 'MainMeter/kW', unit: 'kW', value: (t) => round(410 + 35 * wave(t, 360, 1), 0) },
];

/** One generated edge-gateway batch: the last `steps` grid samples of each demo point, and one at `now`. */
export function demoGatewayBatch(now: number, gatewayId = 'demo-gateway', steps = 3): GatewayBatch {
  const grid = Math.floor(now / STEP_MS) * STEP_MS;
  const times: number[] = [];
  for (let k = steps - 1; k >= 0; k--) times.push(grid - k * STEP_MS);
  if (now > grid) times.push(now);
  return {
    gateway_id: gatewayId,
    sent_at: new Date(now).toISOString(),
    simulated: true,
    points: times.flatMap((t) => DEMO_GATEWAY_POINTS.map((p) => ({ name: p.name, value: p.value(t), time: new Date(t).toISOString(), unit: p.unit, quality: 'good' }))),
  };
}

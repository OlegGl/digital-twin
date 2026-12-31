/** Inbound data: token auth, LoRaWAN decode + mapping + unit conversion, gateway batches, seen points. */
import { describe, expect, it } from 'vitest';
import { decodeGatewayBatch } from '@/lib/integrations/gateway';
import { authenticateIngest, ingestSamples } from '@/lib/integrations/ingest';
import { handleGatewayBatch, handleInboundRequest, handleLorawanUplink } from '@/lib/integrations/inbound';
import { decodeTtsUplink } from '@/lib/integrations/lorawan';
import {
  canEncryptSecrets, generateInboundToken, hashInboundToken, openOutboundSecret, presentedToken, sealOutboundSecret, verifyInboundToken,
} from '@/lib/integrations/secrets';
import { demoGatewayBatch, demoUplinks } from '@/lib/integrations/simulate';
import { SIMULATED_QUALITY } from '@/lib/integrations/store';
import { NOW, SENSOR, SENSOR_2, demo, iso, setup, uplink } from './integrations-helpers';

const EUI = '0004A30B001C0530';
const MIN = 60_000;

async function lorawan() {
  const ctx = setup();
  const { integration, token } = await ctx.registry.create(demo, { kind: 'lorawan-webhook', name: 'LoRa', buildingId: '2200-westlake' });
  const stored = () => ctx.store.integrations.get(integration.id)!;
  return { ...ctx, id: integration.id, token: token!, stored };
}
async function gateway() {
  const ctx = setup();
  const { integration, token } = await ctx.registry.create(demo, { kind: 'edge-gateway', name: 'BMS gateway', buildingId: '2200-westlake' });
  const stored = () => ctx.store.integrations.get(integration.id)!;
  return { ...ctx, id: integration.id, token: token!, stored };
}
const post = (token: string | null, body: unknown, header: 'authorization' | 'x-ingest-token' = 'authorization') =>
  new Request('http://twin.test/api/ingest/x', {
    method: 'POST',
    headers: token === null ? {} : header === 'authorization' ? { authorization: `Bearer ${token}` } : { 'x-ingest-token': token },
    body: typeof body === 'string' ? body : JSON.stringify(body),
  });

describe('secrets', () => {
  it('an inbound token verifies only against its own salted hash', () => {
    const token = generateInboundToken();
    const ref = hashInboundToken(token);
    expect(ref).not.toContain(token);
    expect(hashInboundToken(token)).not.toBe(ref); // salted
    expect(verifyInboundToken(token, ref)).toBe(true);
    expect(verifyInboundToken(`${token}x`, ref)).toBe(false);
    expect(verifyInboundToken('', ref)).toBe(false);
    expect(verifyInboundToken(null, ref)).toBe(false);
    expect(verifyInboundToken(token, null)).toBe(false);
    expect(verifyInboundToken(token, 'env:SOMETHING')).toBe(false);
    expect(verifyInboundToken(token, 'hash:v1:zz')).toBe(false);
  });

  it('an outbound credential is encrypted under the env key, kept as a reference for env:NAME, refused without a key', () => {
    const env = { INTEGRATIONS_SECRET_KEY: 'a-long-enough-test-key', UTILITY_API_KEY: 'from-env' };
    expect(canEncryptSecrets(env)).toBe(true);
    expect(canEncryptSecrets({})).toBe(false);
    const sealed = sealOutboundSecret('sk-live-123', env);
    expect(sealed).toMatch(/^enc:v1:/);
    expect(sealed).not.toContain('sk-live-123');
    expect(sealOutboundSecret('sk-live-123', env)).not.toBe(sealed); // fresh nonce every time
    expect(openOutboundSecret(sealed, env)).toBe('sk-live-123');
    expect(openOutboundSecret(sealed, { INTEGRATIONS_SECRET_KEY: 'another-long-enough-key' })).toBeNull();
    expect(sealOutboundSecret('env:UTILITY_API_KEY', {})).toBe('env:UTILITY_API_KEY');
    expect(openOutboundSecret('env:UTILITY_API_KEY', env)).toBe('from-env');
    expect(() => sealOutboundSecret('sk-live-123', {})).toThrow(/cannot store a credential/);
  });

  it('reads the token from the Authorization or X-Ingest-Token header, never from the URL', () => {
    expect(presentedToken(new Headers({ authorization: 'Bearer abc' }))).toBe('abc');
    expect(presentedToken(new Headers({ 'x-ingest-token': 'abc' }))).toBe('abc');
    expect(presentedToken(new Headers({ authorization: 'Basic abc' }))).toBeNull();
    expect(presentedToken(new Headers())).toBeNull();
  });
});

describe('token authentication', () => {
  it('wrong token, no token and unknown integration are all 401', async () => {
    const { store, id, token } = await lorawan();
    await expect(authenticateIngest(store, id, 'dti_wrong', 'lorawan-webhook')).rejects.toMatchObject({ status: 401 });
    await expect(authenticateIngest(store, id, null, 'lorawan-webhook')).rejects.toMatchObject({ status: 401 });
    await expect(authenticateIngest(store, 'no-such-integration', token, 'lorawan-webhook')).rejects.toMatchObject({ status: 401 });
    await expect(authenticateIngest(store, id, token, 'lorawan-webhook')).resolves.toMatchObject({ id });
  });

  it('a disabled integration is 403; the wrong endpoint for the kind is 400', async () => {
    const { store, registry, id, token } = await lorawan();
    await expect(authenticateIngest(store, id, token, 'edge-gateway')).rejects.toMatchObject({ status: 400, code: 'wrong-endpoint' });
    await registry.update(demo, id, { enabled: false });
    await expect(authenticateIngest(store, id, token, 'lorawan-webhook')).rejects.toMatchObject({ status: 403, code: 'integration-disabled' });
    // A wrong token on a disabled integration is still 401: nothing is told to a stranger.
    await expect(authenticateIngest(store, id, 'dti_wrong', 'lorawan-webhook')).rejects.toMatchObject({ status: 401 });
  });

  it('a token of one integration does not open another', async () => {
    const a = await lorawan();
    const second = await a.registry.create(demo, { kind: 'lorawan-webhook', name: 'Other', buildingId: '2200-westlake' });
    await expect(authenticateIngest(a.store, second.integration.id, a.token, 'lorawan-webhook')).rejects.toMatchObject({ status: 401 });
  });

  it('over HTTP: 401 / 403 / 400 / 422 / 200, and nothing is stored on a refusal', async () => {
    const { store, registry, id, token } = await lorawan();
    const body = uplink(EUI, { temperature: 21.5 }, NOW);
    const call = (req: Request, target = id) => handleInboundRequest(store, 'lorawan-webhook', target, req);

    expect((await call(post('dti_nope', body))).status).toBe(401);
    expect((await call(post(null, body))).status).toBe(401);
    expect((await call(post(token, body), 'unknown-id')).status).toBe(401);
    expect(store.points.size).toBe(0);

    expect((await call(post(token, '{not json'))).status).toBe(400);
    expect((await call(post(token, { hello: 'world' }))).status).toBe(422);

    const ok = await call(post(token, body, 'x-ingest-token'));
    expect(ok.status).toBe(200);
    const json = await ok.json();
    expect(json).toMatchObject({ ok: true, device: EUI, accepted: 1, unmapped: 1, written: 0 });
    expect(json).not.toHaveProperty('readings');
    expect(ok.headers.get('cache-control')).toBe('no-store');

    await registry.update(demo, id, { enabled: false });
    const refused = await call(post(token, body));
    expect(refused.status).toBe(403);
    expect(await refused.json()).toMatchObject({ code: 'integration-disabled' });
  });
});

describe('LoRaWAN uplink (The Things Stack v3)', () => {
  it('decodes numeric and boolean fields into points keyed by DevEUI and field', () => {
    const d = decodeTtsUplink(uplink(EUI.toLowerCase(), { temperature: 21.5, leak: true, door: false, nested: { battery: 3.6 }, label: 'lobby', list: [1] }, NOW), NOW);
    expect(d.device).toBe(EUI);
    expect(d.applicationId).toBe('westlake');
    expect(d.fPort).toBe(1);
    expect(d.simulated).toBe(false);
    expect(d.samples.map((s) => [s.pointKey, s.value])).toEqual([
      [`${EUI}:temperature`, 21.5], [`${EUI}:leak`, 1], [`${EUI}:door`, 0], [`${EUI}:nested.battery`, 3.6],
    ]);
    expect(d.samples.every((s) => s.time === iso(NOW))).toBe(true);
    expect(d.ignoredFields).toEqual(['label', 'list']);
  });

  it('falls back to device_id, takes the time from the uplink, and explains an undecoded payload', () => {
    const noEui = decodeTtsUplink({ end_device_ids: { device_id: 'room-7' }, uplink_message: { decoded_payload: { t: 1 }, received_at: iso(NOW - MIN) } }, NOW);
    expect(noEui.samples[0]).toMatchObject({ pointKey: 'room-7:t', time: iso(NOW - MIN) });
    const raw = decodeTtsUplink({ end_device_ids: { dev_eui: EUI }, uplink_message: { frm_payload: 'AQID' } }, NOW);
    expect(raw.samples).toEqual([]);
    expect(raw.note).toMatch(/payload formatter/);
    expect(() => decodeTtsUplink({ uplink_message: {} })).toThrow(/Not a The Things Stack uplink/);
    expect(() => decodeTtsUplink({ end_device_ids: {} })).toThrow(/names no device/);
  });

  it('an unmapped point is counted and remembered with its value, never written and never dropped', async () => {
    const { store, id, stored } = await lorawan();
    const r = await handleLorawanUplink(store, stored(), uplink(EUI, { temperature: 21.5, humidity: 40 }, NOW - MIN), { now: NOW });
    expect(r).toMatchObject({ received: 2, accepted: 2, mapped: 0, unmapped: 2, written: 0, generated: false });
    expect(r.unmappedPoints).toEqual([`${EUI}:temperature`, `${EUI}:humidity`]);
    expect(store.readings).toEqual([]);
    const points = await store.getPoints(id);
    expect(points).toHaveLength(2);
    expect(points[0]).toMatchObject({ pointKey: `${EUI}:temperature`, device: EUI, field: 'temperature', lastValue: 21.5, lastTime: iso(NOW - MIN), messageCount: 1, sensorId: null, generated: false });
    expect(stored()).toMatchObject({ status: 'ok', lastReceivedAt: iso(NOW), lastError: null });
  });

  it('a mapped point is converted and written as a reading of its sensor — a real one', async () => {
    const { store, registry, id, stored } = await lorawan();
    await handleLorawanUplink(store, stored(), uplink(EUI, { temperature: 20 }, NOW - 10 * MIN), { now: NOW - 10 * MIN });
    await registry.mapPoint(demo, id, { pointKey: `${EUI}:temperature`, sensorId: SENSOR, conversion: 'c-to-f' }, 'x');
    const r = await handleLorawanUplink(store, stored(), uplink(EUI, { temperature: 21.5, humidity: 40 }, NOW - MIN), { now: NOW });
    expect(r).toMatchObject({ accepted: 2, mapped: 1, unmapped: 1, written: 1, duplicates: 0 });
    expect(store.readings).toEqual([
      { sensorId: SENSOR, time: iso(NOW - 10 * MIN), value: 68, unit: '°F', quality: 'good' }, // written when the point was mapped
      { sensorId: SENSOR, time: iso(NOW - MIN), value: 70.7, unit: '°F', quality: 'good' },
    ]);
    expect(await store.generatedSensorIds('2200-westlake')).toEqual([]);
  });

  it('refuses an uplink of another application when one is configured', async () => {
    const { store, registry, id, stored } = await lorawan();
    await registry.update(demo, id, { config: { applicationId: 'some-other-app' } });
    await expect(handleLorawanUplink(store, stored(), uplink(EUI, { t: 1 }, NOW), { now: NOW })).rejects.toMatchObject({ status: 403, code: 'wrong-application' });
    expect(store.points.size).toBe(0);
  });

  it('rejects a non-finite value, a bad time and a time far in the future, with the reason', async () => {
    const { store, stored } = await lorawan();
    const r = await ingestSamples(store, stored(), [
      { pointKey: 'a', device: 'd', field: 'a', value: 1, time: iso(NOW) },
      { pointKey: 'b', device: 'd', field: 'b', value: Number.NaN, time: iso(NOW) },
      { pointKey: 'c', device: 'd', field: 'c', value: 1, time: 'yesterday' },
      { pointKey: 'e', device: 'd', field: 'e', value: 1, time: iso(NOW + 60 * MIN) },
      { pointKey: '', device: 'd', field: '', value: 1, time: iso(NOW) },
      { pointKey: 'f', device: 'd', field: 'f', value: 1, time: Math.floor(NOW / 1000) }, // epoch seconds, not milliseconds
    ], { now: NOW });
    expect(r).toMatchObject({ received: 6, accepted: 1 });
    expect(r.rejected.map((x) => [x.index, x.reason])).toEqual([[1, 'not-a-number'], [2, 'bad-time'], [3, 'time-in-future'], [4, 'missing-name'], [5, 'bad-time']]);
    expect([...store.points.values()].map((p) => p.pointKey)).toEqual(['a']);
  });
});

describe('generated (simulated) traffic stays marked as test data', () => {
  it('an uplink flagged simulated marks its points generated and writes readings with quality "simulated"', async () => {
    const { store, registry, id, stored } = await lorawan();
    await handleLorawanUplink(store, stored(), uplink(EUI, { temperature: 20 }, NOW - 5 * MIN, { simulated: true }), { now: NOW });
    await registry.mapPoint(demo, id, { pointKey: `${EUI}:temperature`, sensorId: SENSOR }, 'x');
    const r = await handleLorawanUplink(store, stored(), uplink(EUI, { temperature: 21 }, NOW, { simulated: true }), { now: NOW });
    expect(r.generated).toBe(true);
    expect(store.readings.map((x) => x.quality)).toEqual([SIMULATED_QUALITY, SIMULATED_QUALITY]);
    expect(await store.generatedSensorIds('2200-westlake')).toEqual([SENSOR]);
    expect(await store.generatedSensorIds('another-building')).toEqual([]);
  });

  it('the mark is sticky: a later unflagged uplink on a generated point is still test data', async () => {
    const { store, registry, id, stored } = await lorawan();
    await handleLorawanUplink(store, stored(), uplink(EUI, { temperature: 20 }, NOW - 5 * MIN, { simulated: true }), { now: NOW });
    await registry.mapPoint(demo, id, { pointKey: `${EUI}:temperature`, sensorId: SENSOR }, 'x');
    await handleLorawanUplink(store, stored(), uplink(EUI, { temperature: 21 }, NOW), { now: NOW });
    expect(store.readings.at(-1)).toMatchObject({ value: 21, quality: SIMULATED_QUALITY });
    expect((await store.getPoints(id))[0].generated).toBe(true);
  });

  it('genuine traffic on another point of the same integration is not affected', async () => {
    const { store, registry, id, stored } = await lorawan();
    await handleLorawanUplink(store, stored(), uplink('A84041FFFF000002', { temperature_c: 20 }, NOW - MIN, { simulated: true }), { now: NOW });
    await handleLorawanUplink(store, stored(), uplink(EUI, { temperature: 20 }, NOW - MIN), { now: NOW });
    await registry.mapPoint(demo, id, { pointKey: `${EUI}:temperature`, sensorId: SENSOR }, 'x');
    await registry.mapPoint(demo, id, { pointKey: 'A84041FFFF000002:temperature_c', sensorId: SENSOR_2 }, 'x');
    expect(Object.fromEntries(store.readings.map((r) => [r.sensorId, r.quality]))).toEqual({ [SENSOR]: 'good', [SENSOR_2]: SIMULATED_QUALITY });
    expect(await store.generatedSensorIds('2200-westlake')).toEqual([SENSOR_2]);
  });

  it('"Simulate device traffic" sends flagged uplinks for three demo devices through the real logic', async () => {
    const { store, registry, id } = await lorawan();
    expect(demoUplinks(NOW).every((u) => u.simulated === true)).toBe(true);
    const r = await registry.simulate(demo, id);
    expect(r).toMatchObject({ messages: 12, written: 0, points: 6, devices: ['Leak detector', 'Room temperature', 'Door contact'] });
    expect([...store.points.values()].every((p) => p.generated)).toBe(true);
    expect((await registry.get(demo, id)).stats).toMatchObject({ lastHour: 12, lastDay: 12, generated: 6, unmapped: 6 });
    // Pressing again re-sends the same grid samples: mapped ones are stored once.
    await registry.mapPoint(demo, id, { pointKey: 'A84041FFFF000002:temperature_c', sensorId: SENSOR, conversion: 'c-to-f' }, 'x');
    const again = await registry.simulate(demo, id);
    expect(again.written).toBe(3); // three grid samples; the "now" one was written when the point was mapped
    expect(again.duplicates).toBe(1);
    expect((await registry.simulate(demo, id)).written).toBe(0);
    expect(store.readings.every((x) => x.quality === SIMULATED_QUALITY && x.sensorId === SENSOR)).toBe(true);
  });

  it('a disabled integration takes no simulated traffic', async () => {
    const { registry, id } = await lorawan();
    await registry.update(demo, id, { enabled: false });
    await expect(registry.simulate(demo, id)).rejects.toMatchObject({ status: 409 });
  });
});

describe('edge-gateway batch', () => {
  const point = (name: string, value: number | boolean, at: number, extra: Record<string, unknown> = {}) => ({ name, value, time: iso(at), ...extra });

  it('decodes names, numbers, booleans, ISO and epoch times', () => {
    const d = decodeGatewayBatch({ gateway_id: 'gw-1', points: [point('AHU-1/SAT', 55.4, NOW, { unit: 'degF', quality: 'good' }), { name: 'Pump/Run', value: true, time: NOW }] });
    expect(d.gatewayId).toBe('gw-1');
    expect(d.samples).toEqual([
      { pointKey: 'AHU-1/SAT', device: 'gw-1', field: 'AHU-1/SAT', value: 55.4, time: iso(NOW), unit: 'degF', quality: 'good' },
      { pointKey: 'Pump/Run', device: 'gw-1', field: 'Pump/Run', value: 1, time: NOW, unit: null, quality: null },
    ]);
    expect(() => decodeGatewayBatch({ points: [] })).toThrow(/Not a gateway batch/);
    expect(() => decodeGatewayBatch({ points: [{ name: 'x', value: 'hot', time: iso(NOW) }] })).toThrow(/Not a gateway batch/);
  });

  it('writes mapped points with the gateway\'s own timestamps and keeps its quality flag', async () => {
    const { store, registry, id, stored } = await gateway();
    await registry.mapPoint(demo, id, { pointKey: 'AHU-1/SAT', sensorId: SENSOR }, 'x');
    const r = await handleGatewayBatch(store, stored(), {
      gateway_id: 'gw-1',
      points: [point('AHU-1/SAT', 55.4, NOW - 10 * MIN, { quality: 'uncertain' }), point('AHU-1/SAT', 55.9, NOW - 5 * MIN), point('CHW/Supply', 44, NOW - 5 * MIN)],
    }, { now: NOW });
    expect(r).toMatchObject({ received: 3, accepted: 3, mapped: 2, unmapped: 1, written: 2, duplicates: 0, unmappedPoints: ['CHW/Supply'] });
    expect(store.readings).toEqual([
      { sensorId: SENSOR, time: iso(NOW - 10 * MIN), value: 55.4, unit: '°F', quality: 'uncertain' },
      { sensorId: SENSOR, time: iso(NOW - 5 * MIN), value: 55.9, unit: '°F', quality: 'good' },
    ]);
  });

  it('is idempotent: the same batch delivered twice writes nothing the second time', async () => {
    const { store, registry, id, stored } = await gateway();
    await registry.mapPoint(demo, id, { pointKey: 'AHU-1/SAT', sensorId: SENSOR }, 'x');
    const batch = { points: [point('AHU-1/SAT', 55.4, NOW - 10 * MIN), point('AHU-1/SAT', 55.9, NOW - 5 * MIN)] };
    expect(await handleGatewayBatch(store, stored(), batch, { now: NOW })).toMatchObject({ written: 2, duplicates: 0 });
    expect(await handleGatewayBatch(store, stored(), batch, { now: NOW + MIN })).toMatchObject({ written: 0, duplicates: 2 });
    expect(store.readings).toHaveLength(2);
    // A duplicate inside one batch is stored once (the later entry wins).
    const twice = { points: [point('AHU-1/SAT', 1, NOW), point('AHU-1/SAT', 2, NOW)] };
    expect(await handleGatewayBatch(store, stored(), twice, { now: NOW })).toMatchObject({ mapped: 2, written: 1, duplicates: 1 });
    expect(store.readings.at(-1)).toMatchObject({ time: iso(NOW), value: 2 });
  });

  it('accepts late and out-of-order samples; "last value" follows the sample time, not the arrival order', async () => {
    const { store, registry, id, stored } = await gateway();
    await registry.mapPoint(demo, id, { pointKey: 'AHU-1/SAT', sensorId: SENSOR }, 'x');
    await handleGatewayBatch(store, stored(), { points: [point('AHU-1/SAT', 57, NOW - MIN)] }, { now: NOW });
    // A batch held back by a network outage arrives afterwards, itself out of order.
    const late = await handleGatewayBatch(store, stored(), { points: [point('AHU-1/SAT', 52, NOW - 6 * 3_600_000), point('AHU-1/SAT', 51, NOW - 7 * 3_600_000)] }, { now: NOW + MIN });
    expect(late).toMatchObject({ written: 2, rejected: [] });
    expect(store.readings.map((r) => r.value)).toEqual([57, 52, 51]);
    const [p] = await store.getPoints(id);
    expect(p).toMatchObject({ lastValue: 57, lastTime: iso(NOW - MIN), messageCount: 3, lastSeenAt: iso(NOW + MIN) });
  });

  it('refuses a batch from another gateway when one is configured', async () => {
    const { store, registry, id, stored } = await gateway();
    await registry.update(demo, id, { config: { gatewayId: 'gw-westlake-01' } });
    await expect(handleGatewayBatch(store, stored(), { gateway_id: 'gw-evil', points: [point('a', 1, NOW)] }, { now: NOW })).rejects.toMatchObject({ status: 403 });
    await expect(handleGatewayBatch(store, stored(), { gateway_id: 'gw-westlake-01', points: [point('a', 1, NOW)] }, { now: NOW })).resolves.toMatchObject({ accepted: 1 });
  });

  it('a batch flagged simulated is test data too', async () => {
    const { store, stored } = await gateway();
    const r = await handleGatewayBatch(store, stored(), demoGatewayBatch(NOW), { now: NOW });
    expect(r.generated).toBe(true);
    expect([...store.points.values()].every((p) => p.generated)).toBe(true);
  });

  it('counts messages per integration for the last hour and day', async () => {
    const { store, registry, id, stored, clock } = await gateway();
    for (const ago of [30 * 3_600_000, 5 * 3_600_000, 20 * MIN, 0]) {
      await handleGatewayBatch(store, stored(), { points: [point('a', 1, NOW - ago)] }, { now: NOW - ago });
    }
    clock.now = NOW;
    expect((await registry.get(demo, id)).stats).toMatchObject({ lastHour: 2, lastDay: 3 });
  });
});

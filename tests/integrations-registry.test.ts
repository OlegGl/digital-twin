/** Integration registry: CRUD, tenant isolation, secrets never leaving, point mapping. */
import { describe, expect, it } from 'vitest';
import { verifyInboundToken } from '@/lib/integrations/secrets';
import { SIMULATED_QUALITY } from '@/lib/integrations/store';
import { CONNECTORS, CONNECTOR_KINDS, FEEDS, FEED_BUILDING_IDS, FEED_SOURCES, feedIntegrationId } from '@/lib/integrations/connectors';
import { getRealWorldSite } from '@/lib/realworld/site';
import { INTEGRATIONS_DDL } from '@/lib/integrations/schema';
import { NOW, SENSOR, SENSOR_2, demo, feedRow, iso, other, setup } from './integrations-helpers';

const lora = { kind: 'lorawan-webhook', name: 'Leak sensors', buildingId: '2200-westlake' };

describe('connector definitions', () => {
  it('declare direction, cadence, config schema and secret for every kind', () => {
    expect([...CONNECTOR_KINDS]).toEqual(['lorawan-webhook', 'edge-gateway', 'public-feed', 'utility', 'maintenance']);
    for (const kind of CONNECTOR_KINDS) {
      const def = CONNECTORS[kind];
      expect(def.kind).toBe(kind);
      expect(['read', 'write']).toContain(def.direction);
      expect(typeof def.config.parse).toBe('function');
    }
    expect(CONNECTORS['lorawan-webhook'].secret).toBe('inbound-token');
    expect(CONNECTORS['edge-gateway'].secret).toBe('inbound-token');
    expect(CONNECTORS['public-feed'].secret).toBe('none');
    expect(CONNECTORS.utility.secret).toBe('outbound-credential');
    expect(CONNECTORS.maintenance.direction).toBe('write');
    expect(CONNECTORS.maintenance.creatable).toBe(false);
    expect(CONNECTORS['public-feed'].creatable).toBe(false);
  });

  it('there is one feed per existing real-world source', () => {
    expect(Object.keys(FEEDS).sort()).toEqual([...FEED_SOURCES].sort());
  });
});

describe('schema', () => {
  it('is additive and idempotent, and never touches sensor_readings', () => {
    for (const s of INTEGRATIONS_DDL) {
      expect(s).toMatch(/^\s*(CREATE TABLE IF NOT EXISTS|CREATE (UNIQUE )?INDEX IF NOT EXISTS|INSERT INTO integrations )/);
      expect(s).not.toMatch(/\b(DROP|TRUNCATE|DELETE|ALTER|UPDATE)\b/i);
      expect(s).not.toMatch(/sensor_readings/);
      if (/^\s*INSERT/.test(s)) expect(s).toMatch(/ON CONFLICT \(id\) DO NOTHING/);
    }
  });

  it('seeds the six public feeds of each real-world site of the demo tenant with stable ids', () => {
    const seeds = INTEGRATIONS_DDL.filter((s) => /^\s*INSERT INTO integrations/.test(s));
    expect(seeds).toHaveLength(6 * FEED_BUILDING_IDS.length);
    for (const buildingId of FEED_BUILDING_IDS) {
      // Every building with feeds is a configured site, and the other way round.
      expect(getRealWorldSite(buildingId)).not.toBeNull();
      for (const source of FEED_SOURCES) {
        expect(seeds.some((s) => s.includes(`'${feedIntegrationId(buildingId, source)}'`) && s.includes(`'${buildingId}'`) && s.includes(`'tenant-demo'`) && s.includes(`'public-feed'`))).toBe(true);
      }
    }
    expect([...FEED_BUILDING_IDS]).toEqual(['2200-westlake', 'newmark-tower']);
  });
});

describe('create', () => {
  it('creates a pending push integration and returns its token once — only a hash is stored', async () => {
    const { registry, store } = setup();
    const { integration, token } = await registry.create(demo, lora);
    expect(integration).toMatchObject({ kind: 'lorawan-webhook', name: 'Leak sensors', direction: 'read', status: 'pending', tenantId: 'tenant-demo', hasSecret: true });
    expect(integration.expectedCadenceSeconds).toBe(900);
    expect(integration.ingestPath).toBe(`/api/ingest/lorawan/${integration.id}`);
    expect(token).toMatch(/^dti_[A-Za-z0-9_-]{43}$/);

    const stored = store.integrations.get(integration.id)!;
    expect(stored.secretRef).toMatch(/^hash:v1:[0-9a-f]{32}:[0-9a-f]{64}$/);
    expect(stored.secretRef).not.toContain(token!);
    expect(verifyInboundToken(token, stored.secretRef)).toBe(true);
  });

  it('never returns the secret reference or the token from any read', async () => {
    const { registry } = setup();
    const { integration, token } = await registry.create(demo, lora);
    const views = [await registry.get(demo, integration.id), ...(await registry.list(demo)), (await registry.points(demo, integration.id)).integration];
    for (const v of views) {
      expect(v).not.toHaveProperty('secretRef');
      expect(JSON.stringify(v)).not.toContain(token!);
      expect(JSON.stringify(v)).not.toContain('hash:v1');
    }
  });

  it('validates kind, name, building, cadence and config', async () => {
    const { registry } = setup();
    await expect(registry.create(demo, { ...lora, kind: 'public-feed' })).rejects.toMatchObject({ status: 400, code: 'kind-not-creatable' });
    await expect(registry.create(demo, { ...lora, kind: 'maintenance' })).rejects.toMatchObject({ status: 400 });
    await expect(registry.create(demo, { ...lora, kind: 'nope' })).rejects.toMatchObject({ status: 400 });
    await expect(registry.create(demo, { ...lora, name: '  ' })).rejects.toThrow();
    await expect(registry.create(demo, { ...lora, buildingId: 'no-such-building' })).rejects.toMatchObject({ code: 'building-not-found' });
    await expect(registry.create(demo, { ...lora, buildingId: null })).rejects.toMatchObject({ code: 'building-required' });
    await expect(registry.create(demo, { ...lora, expectedCadenceSeconds: 1 })).rejects.toThrow();
    await expect(registry.create(demo, { kind: 'utility', name: 'Utility', config: {} })).rejects.toThrow();
  });

  it('keeps only known config keys', async () => {
    const { registry } = setup();
    const { integration } = await registry.create(demo, { ...lora, config: { applicationId: ' westlake ', token: 'leak-me', other: 1 } });
    expect(integration.config).toEqual({ networkServer: 'the-things-stack', applicationId: 'westlake' });
  });

  it('a utility credential is refused without an encryption key, accepted as an env reference', async () => {
    const { registry, store } = setup();
    const utility = { kind: 'utility', name: 'City Light', config: { provider: 'Seattle City Light' } };
    const before = process.env.INTEGRATIONS_SECRET_KEY;
    delete process.env.INTEGRATIONS_SECRET_KEY;
    try {
      await expect(registry.create(demo, { ...utility, secret: 'sk-live-123' })).rejects.toMatchObject({ status: 400, code: 'secret-not-storable' });
      const { integration, token } = await registry.create(demo, { ...utility, secret: 'env:UTILITY_API_KEY' });
      expect(token).toBeNull();
      expect(integration.hasSecret).toBe(true);
      expect(store.integrations.get(integration.id)!.secretRef).toBe('env:UTILITY_API_KEY');
      process.env.INTEGRATIONS_SECRET_KEY = 'a-long-enough-test-key';
      const sealed = await registry.create(demo, { ...utility, secret: 'sk-live-123' });
      const ref = store.integrations.get(sealed.integration.id)!.secretRef!;
      expect(ref).toMatch(/^enc:v1:/);
      expect(ref).not.toContain('sk-live-123');
    } finally {
      if (before === undefined) delete process.env.INTEGRATIONS_SECRET_KEY;
      else process.env.INTEGRATIONS_SECRET_KEY = before;
    }
  });
});

describe('tenant isolation', () => {
  it('an integration of another tenant is not listed and is "not found" for every operation', async () => {
    const { registry, store } = setup();
    const { integration } = await registry.create(demo, lora);
    const id = integration.id;
    expect(await registry.list(other)).toEqual([]);
    const denied = [
      registry.get(other, id),
      registry.update(other, id, { name: 'x' }),
      registry.rotateToken(other, id),
      registry.remove(other, id),
      registry.points(other, id),
      registry.mapPoint(other, id, { pointKey: 'a:b', sensorId: SENSOR }, 'x'),
      registry.sendTest(other, id),
      registry.simulate(other, id),
      registry.clearTestData(other, id),
    ];
    for (const p of denied) await expect(p).rejects.toMatchObject({ status: 404 });
    expect(store.integrations.get(id)!.name).toBe('Leak sensors');
    expect(store.points.size).toBe(0);
  });

  it('a new integration is stamped with the caller\'s tenant, whatever the input says', async () => {
    const { registry } = setup();
    const { integration } = await registry.create(other, { ...lora, tenantId: 'tenant-demo' });
    expect(integration.tenantId).toBe('tenant-other');
    expect((await registry.list(demo)).length).toBe(0);
    expect((await registry.list(other)).length).toBe(1);
  });
});

describe('update, enable / disable, rotate, delete', () => {
  it('updates name and cadence and reports what changed', async () => {
    const { registry } = setup();
    const { integration } = await registry.create(demo, lora);
    const r = await registry.update(demo, integration.id, { name: 'Garage leak sensors', expectedCadenceSeconds: 600 });
    expect(r.changed).toEqual(['name', 'expectedCadenceSeconds']);
    expect(r.integration).toMatchObject({ name: 'Garage leak sensors', expectedCadenceSeconds: 600 });
    expect((await registry.update(demo, integration.id, { name: 'Garage leak sensors' })).changed).toEqual([]);
  });

  it('disable → disabled; enable → pending before any data, ok after', async () => {
    const { registry, store } = setup();
    const { integration } = await registry.create(demo, lora);
    expect((await registry.update(demo, integration.id, { enabled: false })).integration.status).toBe('disabled');
    expect((await registry.update(demo, integration.id, { enabled: true })).integration.status).toBe('pending');
    store.integrations.set(integration.id, { ...store.integrations.get(integration.id)!, lastReceivedAt: iso(NOW - 60_000), status: 'disabled' });
    expect((await registry.update(demo, integration.id, { enabled: true })).integration.status).toBe('ok');
  });

  it('rotating the token invalidates the old one', async () => {
    const { registry, store } = setup();
    const { integration, token } = await registry.create(demo, lora);
    const rotated = await registry.rotateToken(demo, integration.id);
    expect(rotated.token).not.toBe(token);
    const ref = store.integrations.get(integration.id)!.secretRef;
    expect(verifyInboundToken(token, ref)).toBe(false);
    expect(verifyInboundToken(rotated.token, ref)).toBe(true);
    expect(rotated.integration).not.toHaveProperty('secretRef');
  });

  it('a built-in public feed cannot be changed, rotated or deleted', async () => {
    const { registry } = setup({}, [feedRow('feed-2200-westlake-weather')]);
    const id = 'feed-2200-westlake-weather';
    await expect(registry.update(demo, id, { enabled: false })).rejects.toMatchObject({ status: 409, code: 'built-in' });
    await expect(registry.rotateToken(demo, id)).rejects.toMatchObject({ status: 409 });
    await expect(registry.remove(demo, id)).rejects.toMatchObject({ status: 409 });
    const [view] = await registry.list(demo);
    expect(view).toMatchObject({ builtIn: true, hasSecret: false, ingestPath: null, transport: 'poll' });
  });

  it('a maintenance integration (team C) is listed, not editable here', async () => {
    const { registry } = setup({}, [feedRow('wo-1', { kind: 'maintenance', name: 'Work orders', direction: 'write', config: {}, secretRef: 'env:WO_KEY' })]);
    const [view] = await registry.list(demo);
    expect(view).toMatchObject({ kind: 'maintenance', managedElsewhere: true, hasSecret: true });
    expect(view).not.toHaveProperty('secretRef');
    await expect(registry.update(demo, 'wo-1', { name: 'x' })).rejects.toMatchObject({ status: 409, code: 'managed-elsewhere' });
  });

  it('delete removes the integration and its points', async () => {
    const { registry, store } = setup();
    const { integration } = await registry.create(demo, lora);
    await registry.simulate(demo, integration.id);
    expect(store.points.size).toBeGreaterThan(0);
    await registry.remove(demo, integration.id);
    expect(store.integrations.size).toBe(0);
    expect(store.points.size).toBe(0);
  });
});

describe('status shown to the operator', () => {
  it('an ok source that has gone quiet is shown as degraded', async () => {
    const { registry, store, clock } = setup();
    const { integration } = await registry.create(demo, { ...lora, expectedCadenceSeconds: 300 });
    store.integrations.set(integration.id, { ...store.integrations.get(integration.id)!, status: 'ok', lastReceivedAt: iso(NOW) });
    expect(await registry.get(demo, integration.id)).toMatchObject({ status: 'ok', freshness: 'fresh' });
    clock.now = NOW + 8 * 60_000;
    expect(await registry.get(demo, integration.id)).toMatchObject({ status: 'degraded', storedStatus: 'ok', freshness: 'late' });
    clock.now = NOW + 16 * 60_000;
    expect(await registry.get(demo, integration.id)).toMatchObject({ status: 'degraded', freshness: 'stale' });
  });
});

describe('point mapping', () => {
  async function withPoints() {
    const ctx = setup();
    const { integration } = await ctx.registry.create(demo, lora);
    await ctx.registry.simulate(demo, integration.id);
    return { ...ctx, id: integration.id };
  }
  const TEMP = 'A84041FFFF000002:temperature_c';

  it('lists every point seen, unmapped, with its newest value and time', async () => {
    const { registry, id } = await withPoints();
    const { points, integration } = await registry.points(demo, id);
    expect(points.map((p) => p.pointKey)).toEqual([
      'A84041FFFF000001:battery_v', 'A84041FFFF000001:leak',
      'A84041FFFF000002:humidity_pct', 'A84041FFFF000002:temperature_c',
      'A84041FFFF000003:door_open', 'A84041FFFF000003:open_count',
    ]);
    expect(points.every((p) => p.sensorId === null && p.lastTime && p.lastValue !== null)).toBe(true);
    expect(integration.stats).toMatchObject({ mapped: 0, unmapped: 6, generated: 6 });
  });

  it('maps a point to a sensor with a unit conversion and writes the newest value at once', async () => {
    const { registry, store, id } = await withPoints();
    const before = (await registry.points(demo, id)).points.find((p) => p.pointKey === TEMP)!;
    const r = await registry.mapPoint(demo, id, { pointKey: TEMP, sensorId: SENSOR, conversion: 'c-to-f' }, 'Ada Admin');
    expect(r.point).toMatchObject({ sensorId: SENSOR, buildingId: '2200-westlake', conversion: 'c-to-f', scale: 1.8, shift: 32, unit: '°F', mappedBy: 'Ada Admin' });
    expect(r.backfilled).toBe(true);
    expect(store.readings).toEqual([
      { sensorId: SENSOR, time: before.lastTime, value: Math.round((before.lastValue! * 1.8 + 32) * 1e6) / 1e6, unit: '°F', quality: SIMULATED_QUALITY },
    ]);
    expect((await registry.get(demo, id)).stats).toMatchObject({ mapped: 1, unmapped: 5 });
  });

  it('refuses a sensor of another building, an unknown conversion, a zero scale, and a sensor already fed', async () => {
    const { registry, id } = await withPoints();
    await expect(registry.mapPoint(demo, id, { pointKey: TEMP, sensorId: 'not-a-sensor' }, 'x')).rejects.toMatchObject({ code: 'sensor-not-found' });
    await expect(registry.mapPoint(demo, id, { pointKey: TEMP, sensorId: SENSOR, conversion: 'furlongs' }, 'x')).rejects.toMatchObject({ code: 'bad-conversion' });
    await expect(registry.mapPoint(demo, id, { pointKey: TEMP, sensorId: SENSOR, conversion: 'custom', scale: 0 }, 'x')).rejects.toMatchObject({ code: 'bad-conversion' });
    await registry.mapPoint(demo, id, { pointKey: TEMP, sensorId: SENSOR }, 'x');
    await expect(registry.mapPoint(demo, id, { pointKey: 'A84041FFFF000002:humidity_pct', sensorId: SENSOR }, 'x')).rejects.toMatchObject({ status: 409, code: 'sensor-taken' });
    // Re-mapping the same point (changing the conversion) is fine.
    await expect(registry.mapPoint(demo, id, { pointKey: TEMP, sensorId: SENSOR, conversion: 'custom', scale: 2, shift: 1 }, 'x')).resolves.toMatchObject({ point: { scale: 2, shift: 1 } });
  });

  it('unmapping a generated point removes its test readings and releases the sensor', async () => {
    const { registry, store, id } = await withPoints();
    await registry.mapPoint(demo, id, { pointKey: TEMP, sensorId: SENSOR, conversion: 'c-to-f' }, 'x');
    expect(store.readings.length).toBe(1);
    const r = await registry.mapPoint(demo, id, { pointKey: TEMP, sensorId: null }, 'x');
    expect(r).toMatchObject({ previousSensorId: SENSOR, point: { sensorId: null, scale: 1, shift: 0 } });
    expect(store.purged).toEqual([[SENSOR]]);
    expect(store.readings).toEqual([]);
    // The point is still listed: unmapped, not forgotten.
    expect((await registry.points(demo, id)).points.find((p) => p.pointKey === TEMP)).toMatchObject({ sensorId: null, generated: true });
  });

  it('moving a generated point to another sensor releases the first', async () => {
    const { registry, store, id } = await withPoints();
    await registry.mapPoint(demo, id, { pointKey: TEMP, sensorId: SENSOR }, 'x');
    await registry.mapPoint(demo, id, { pointKey: TEMP, sensorId: SENSOR_2 }, 'x');
    expect(store.purged).toEqual([[SENSOR]]);
    expect(store.readings.map((r) => r.sensorId)).toEqual([SENSOR_2]);
  });

  it('clearing test data removes the generated points and releases their sensors', async () => {
    const { registry, store, id } = await withPoints();
    await registry.mapPoint(demo, id, { pointKey: TEMP, sensorId: SENSOR }, 'x');
    const r = await registry.clearTestData(demo, id);
    expect(r).toEqual({ points: 6, releasedSensorIds: [SENSOR] });
    expect(store.points.size).toBe(0);
    expect(store.readings).toEqual([]);
  });

  it('a public feed has no points to map', async () => {
    const { registry } = setup({}, [feedRow('feed-x')]);
    await expect(registry.mapPoint(demo, 'feed-x', { pointKey: 'a', sensorId: SENSOR }, 'x')).rejects.toMatchObject({ status: 409, code: 'not-inbound' });
    await expect(registry.simulate(demo, 'feed-x')).rejects.toMatchObject({ status: 409 });
  });
});

describe('send test message', () => {
  it('runs a sample through the real endpoint logic as a dry run: nothing is stored', async () => {
    const { registry, store } = setup();
    const { integration } = await registry.create(demo, lora);
    const r = await registry.sendTest(demo, integration.id);
    expect(r.ok).toBe(true);
    expect(r.outcome).toMatchObject({ dryRun: true, accepted: 2, mapped: 0, unmapped: 2, written: 0 });
    expect(r.detail).toMatch(/Dry run — nothing was stored/);
    expect(store.points.size).toBe(0);
    expect(store.readings).toEqual([]);
    expect(store.integrations.get(integration.id)!.lastReceivedAt).toBeNull();
  });

  it('for a public feed, reads the source', async () => {
    const { registry } = setup({ testFeed: async () => ({ ok: true, detail: 'answered' }) }, [feedRow('feed-x')]);
    expect(await registry.sendTest(demo, 'feed-x')).toEqual({ ok: true, detail: 'answered' });
  });

  it('says so when a kind has no connector to test', async () => {
    const { registry } = setup();
    const { integration } = await registry.create(demo, { kind: 'utility', name: 'City Light', config: { provider: 'SCL' } });
    expect(await registry.sendTest(demo, integration.id)).toMatchObject({ ok: false });
  });
});

describe('public feeds are refreshed lazily when listed', () => {
  it('asks for a refresh once per list and re-reads the rows', async () => {
    let calls = 0;
    const ctx = setup({
      refreshFeeds: async (list) => {
        calls++;
        expect(list.map((i) => i.id)).toEqual(['feed-x']);
        ctx.store.integrations.set('feed-x', { ...ctx.store.integrations.get('feed-x')!, status: 'ok', lastReceivedAt: iso(NOW) });
      },
    }, [feedRow('feed-x')]);
    const [view] = await ctx.registry.list(demo);
    expect(calls).toBe(1);
    expect(view).toMatchObject({ status: 'ok', lastReceivedAt: iso(NOW), freshness: 'fresh' });
  });
});

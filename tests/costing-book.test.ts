/**
 * The cost book: defaults, stored rows over defaults, tenant isolation, the
 * edit rules, the fallback when the store is unavailable, and the shape of
 * the seed that runs against the production database.
 */
import { describe, expect, it } from 'vitest';
import {
  CostingError, DEFAULT_RATES, DEGRADED_COSTS, MemoryCostStore, buildCostBook, createCostingService, defaultAssumptions, defaultCostBook,
  defaultTariffs, listRates, rateId, tariffKey, type CostStore,
} from '@/lib/costing';
import { COSTING_DDL, costingSeedStatements } from '@/lib/costing/schema';
import { CostAssumptionSchema, DEMO_TENANT_ID, TariffSchema } from '@/lib/platform';

const OTHER = 'tenant-other';

describe('defaults', () => {
  it('cover the tariffs and every class of assumption the estimates need', () => {
    const keys = DEFAULT_RATES.map((r) => r.key);
    expect(new Set(keys).size).toBe(keys.length);
    for (const key of [
      'tariff.electricity.energy', 'tariff.electricity.demand', 'tariff.gas', 'tariff.water', 'tariff.sewer', 'tariff.carbon',
      'labour.technician.hourly', 'labour.callout.hours', 'labour.emergency.multiplier',
      'equipment.boiler', 'equipment.heat-pump', 'equipment.pump', 'equipment.compressor-rack', 'equipment.elevator-repair',
      'equipment.panel-breaker', 'equipment.sprinkler-repair',
      'downtime.hotel', 'downtime.event', 'downtime.grocery', 'downtime.retail', 'downtime.residential',
      'spoilage.case.value', 'damage.water.per-sqft', 'emissions.electricity', 'emissions.gas',
      'prob.hvac-zone-temp', 'prob.refrigeration-loss', 'prob.chiller-degradation', 'prob.water-leak', 'prob.electrical-overload',
      'prob.power-loss', 'prob.sensor-offline', 'prob.fire-alarm', 'prob.elevator-fault', 'prob.gas-leak',
    ]) expect(keys, key).toContain(key);
    for (const r of DEFAULT_RATES) {
      expect(r.low, r.key).toBeLessThanOrEqual(r.value);
      expect(r.value, r.key).toBeLessThanOrEqual(r.high);
      expect(r.low, r.key).toBeGreaterThanOrEqual(0);
      if (r.unit === 'probability') expect(r.high, r.key).toBeLessThanOrEqual(1);
      expect(r.feeds.length, r.key).toBeGreaterThan(0);
    }
  });

  it('are valid platform rows with stable, tenant-specific ids', () => {
    for (const t of defaultTariffs()) {
      expect(TariffSchema.safeParse(t).success, t.id).toBe(true);
      expect(t.id).toBe(rateId('tariff', DEMO_TENANT_ID, tariffKey(t)!));
      expect(t.origin).toBe('generated');
    }
    for (const a of defaultAssumptions()) {
      expect(CostAssumptionSchema.safeParse(a).success, a.id).toBe(true);
      expect(a.id).toBe(rateId('assumption', DEMO_TENANT_ID, a.key));
      expect(a.origin).toBe('generated');
    }
    expect(defaultTariffs(OTHER)[0].id).toContain(OTHER);
    expect(defaultTariffs().length + defaultAssumptions().length).toBe(DEFAULT_RATES.length);
  });
});

describe('buildCostBook', () => {
  it('uses the stored row where there is one and the default elsewhere', () => {
    const labour = { ...defaultAssumptions().find((a) => a.key === 'labour.technician.hourly')!, value: 160, low: 120, high: 210, origin: 'configured' as const };
    const book = buildCostBook({ tenantId: DEMO_TENANT_ID, assumptions: [labour] });
    expect(book.rates['labour.technician.hourly']).toMatchObject({ value: 160, low: 120, high: 210, origin: 'configured', isDefault: false, unit: '$/h' });
    expect(book.rates['labour.callout.hours']).toMatchObject({ value: 3, origin: 'generated', isDefault: true });
    expect(Object.keys(book.rates).length).toBe(DEFAULT_RATES.length);
    expect(listRates(book)[0].key).toBe('tariff.electricity.energy');
  });

  it('reads a tariff’s range from its structure and shows the currency in the unit', () => {
    const energy = { ...defaultTariffs().find((t) => tariffKey(t) === 'tariff.electricity.energy')!, rate: 0.12, structure: { key: 'tariff.electricity.energy', low: 0.11, high: 0.14 }, origin: 'real' as const, source: 'https://example.org/rates' };
    const r = buildCostBook({ tenantId: DEMO_TENANT_ID, tariffs: [energy] }).rates['tariff.electricity.energy'];
    expect(r).toMatchObject({ value: 0.12, low: 0.11, high: 0.14, unit: '$/kWh', origin: 'real', reference: 'https://example.org/rates', source: 'tariff' });
    // A tariff with no stated range collapses to its rate.
    const flat = buildCostBook({ tenantId: DEMO_TENANT_ID, tariffs: [{ ...energy, structure: { key: 'tariff.electricity.energy' } }] }).rates['tariff.electricity.energy'];
    expect([flat.low, flat.value, flat.high]).toEqual([0.12, 0.12, 0.12]);
  });

  it('a building row wins over the tenant row — for that building only', () => {
    const base = defaultAssumptions().find((a) => a.key === 'downtime.retail')!;
    const tenantWide = { ...base, value: 50, low: 20, high: 120, origin: 'configured' as const };
    const forBuilding = { ...base, id: `${base.id}:b1`, buildingId: 'b1', value: 90, low: 60, high: 150, origin: 'configured' as const };
    const rows = [forBuilding, tenantWide];
    expect(buildCostBook({ tenantId: DEMO_TENANT_ID, buildingId: 'b1', assumptions: rows }).rates['downtime.retail'].value).toBe(90);
    expect(buildCostBook({ tenantId: DEMO_TENANT_ID, buildingId: 'b2', assumptions: rows }).rates['downtime.retail'].value).toBe(50);
    expect(buildCostBook({ tenantId: DEMO_TENANT_ID, assumptions: rows }).rates['downtime.retail'].value).toBe(50);
  });

  it('ignores rows of another tenant', () => {
    const foreign = { ...defaultAssumptions(OTHER).find((a) => a.key === 'labour.technician.hourly')!, value: 999, low: 999, high: 999 };
    const book = buildCostBook({ tenantId: DEMO_TENANT_ID, assumptions: [foreign] });
    expect(book.rates['labour.technician.hourly'].value).toBe(135);
    expect(book.rates['labour.technician.hourly'].id).toContain(DEMO_TENANT_ID);
  });
});

describe('service over a store', () => {
  const service = (store: CostStore = new MemoryCostStore()) => createCostingService({ store, warn: () => undefined });

  it('edits are stored per tenant and never reach another tenant', async () => {
    const store = new MemoryCostStore();
    const s = service(store);
    const saved = await s.edit(DEMO_TENANT_ID, 'assumption', { key: 'labour.technician.hourly', value: 200, low: 150, high: 260 });
    expect(saved).toMatchObject({ key: 'labour.technician.hourly', value: 200, low: 150, high: 260, origin: 'configured', isDefault: false });
    expect((await s.book(DEMO_TENANT_ID)).rates['labour.technician.hourly'].value).toBe(200);
    expect((await s.book(OTHER)).rates['labour.technician.hourly'].value).toBe(135);
    expect(await store.listAssumptions(OTHER)).toEqual([]);

    await s.edit(OTHER, 'assumption', { key: 'labour.technician.hourly', value: 90, low: 80, high: 100 });
    expect((await s.book(DEMO_TENANT_ID)).rates['labour.technician.hourly'].value).toBe(200);
    expect((await s.book(OTHER)).rates['labour.technician.hourly'].value).toBe(90);
    expect((await s.list(OTHER, 'assumption')).rates.find((r) => r.key === 'labour.technician.hourly')!.id).toContain(OTHER);
  });

  it('a store refuses to overwrite another tenant’s row by id', async () => {
    const store = new MemoryCostStore({ assumptions: defaultAssumptions() });
    const stolen = { ...defaultAssumptions()[0], tenantId: OTHER, value: 1, low: 1, high: 1 };
    await expect(store.upsertAssumption(stolen)).rejects.toThrow();
    expect((await store.listAssumptions(DEMO_TENANT_ID))[0].value).toBe(defaultAssumptions()[0].value);
  });

  it('a tariff edit keeps its range, its source and its effective date; a published rate needs a source', async () => {
    const s = service();
    const saved = await s.edit(DEMO_TENANT_ID, 'tariff', {
      key: 'tariff.gas', value: 1.5, low: 1.4, high: 1.6, origin: 'real', reference: 'https://example.org/schedule-31', effectiveFrom: '2026-11-01T00:00:00.000Z',
    });
    expect(saved).toMatchObject({ value: 1.5, low: 1.4, high: 1.6, origin: 'real', reference: 'https://example.org/schedule-31', effectiveFrom: '2026-11-01T00:00:00.000Z', unit: '$/therm' });
    await expect(s.edit(DEMO_TENANT_ID, 'tariff', { key: 'tariff.gas', value: 1.5, low: 1.4, high: 1.6, origin: 'real' })).rejects.toMatchObject({ status: 400 });
  });

  it('rejects edits that are not a range, are negative, are unknown, or are of the wrong kind', async () => {
    const s = service();
    const bad = (source: 'tariff' | 'assumption', input: unknown) => s.edit(DEMO_TENANT_ID, source, input);
    await expect(bad('assumption', { key: 'labour.technician.hourly', value: 100, low: 120, high: 150 })).rejects.toBeInstanceOf(CostingError);
    await expect(bad('assumption', { key: 'labour.technician.hourly', value: 100 })).rejects.toMatchObject({ status: 400 });
    await expect(bad('assumption', { key: 'labour.technician.hourly', value: -1, low: -2, high: 0 })).rejects.toMatchObject({ status: 400 });
    await expect(bad('assumption', { key: 'prob.gas-leak', value: 0.5, low: 0.2, high: 1.5 })).rejects.toMatchObject({ status: 400 });
    await expect(bad('assumption', { key: 'no.such.key', value: 1, low: 1, high: 1 })).rejects.toMatchObject({ status: 404 });
    await expect(bad('assumption', { key: 'tariff.gas', value: 1, low: 1, high: 1 })).rejects.toMatchObject({ status: 404 });
    await expect(bad('tariff', { key: 'tariff.gas', value: 1, low: 1, high: 1, origin: 'generated' })).rejects.toMatchObject({ status: 400 });
    await expect(bad('tariff', { key: 'tariff.gas', value: 1, low: 1, high: 1, tenantId: OTHER })).rejects.toMatchObject({ status: 400 });
    expect((await s.book(DEMO_TENANT_ID)).rates['labour.technician.hourly'].value).toBe(135);
  });

  it('reset puts the demo default back', async () => {
    const s = service();
    await s.edit(DEMO_TENANT_ID, 'tariff', { key: 'tariff.water', value: 9, low: 8, high: 10 });
    const back = await s.reset(DEMO_TENANT_ID, 'tariff', 'tariff.water');
    expect(back).toMatchObject({ value: 6.5, low: 5.8, high: 7.6, origin: 'generated', isDefault: true });
    await expect(s.reset(DEMO_TENANT_ID, 'tariff', 'nope')).rejects.toMatchObject({ status: 404 });
    await expect(s.reset(DEMO_TENANT_ID, 'tariff', undefined)).rejects.toMatchObject({ status: 400 });
  });

  it('falls back to the built-in defaults when the store is unavailable, and says so', async () => {
    const down: CostStore = {
      listTariffs: async () => { throw new Error('connection refused'); },
      listAssumptions: async () => { throw new Error('connection refused'); },
      upsertTariff: async () => { throw new Error('connection refused'); },
      upsertAssumption: async () => { throw new Error('connection refused'); },
    };
    const warnings: string[] = [];
    const s = createCostingService({ store: down, warn: (m) => warnings.push(m) });
    const book = await s.book(DEMO_TENANT_ID, 'b1');
    expect(book.degraded).toBe(DEGRADED_COSTS);
    expect(book.rates).toEqual(defaultCostBook(DEMO_TENANT_ID, 'b1').rates);
    expect(warnings.length).toBe(1);
    expect((await s.list(DEMO_TENANT_ID, 'tariff')).degraded).toBe(DEGRADED_COSTS);
    // A write does not pretend to have worked.
    await expect(s.edit(DEMO_TENANT_ID, 'tariff', { key: 'tariff.gas', value: 1, low: 1, high: 1 })).rejects.toThrow('connection refused');
  });
});

describe('seed statements (run against the production database)', () => {
  it('are additive and repeatable: only INSERT … ON CONFLICT DO NOTHING', () => {
    expect(COSTING_DDL).toHaveLength(2);
    for (const statement of COSTING_DDL) {
      expect(statement).toMatch(/^INSERT INTO (tariffs|cost_assumptions) /);
      expect(statement).toMatch(/ON CONFLICT DO NOTHING$/);
      expect(statement).not.toMatch(/\b(DROP|DELETE|UPDATE|TRUNCATE|ALTER)\b/i);
    }
    expect(costingSeedStatements()).toEqual([...COSTING_DDL]);
  });

  it('seed the demo tenant only, one row per default, with text safely quoted', () => {
    const [tariffs, assumptions] = COSTING_DDL;
    expect(tariffs.match(/'tariff:tenant-demo:/g)).toHaveLength(defaultTariffs().length);
    expect(assumptions.match(/'assumption:tenant-demo:/g)).toHaveLength(defaultAssumptions().length);
    expect(`${tariffs}${assumptions}`).not.toContain(OTHER);
    // Every single quote inside a value is doubled: no odd run of quotes is left.
    const quoted = costingSeedStatements('ten\'ant');
    expect(quoted[0]).toContain("'ten''ant'");
  });
});

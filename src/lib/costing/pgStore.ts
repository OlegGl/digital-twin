/**
 * Tariffs and cost assumptions in Postgres. SERVER ONLY.
 * Every query binds the tenant; an upsert can only replace a row of the same tenant.
 */
import { CostAssumptionSchema, TariffSchema, type CostAssumption, type Tariff } from '@/lib/platform';
import { createSchemaEnsurer, ensurePlatformSchema } from '@/lib/platform/server';
import { COSTING_DDL, COSTING_SCHEMA_NAME } from './schema';
import type { CostStore } from './store';

/** The Neon HTTP client, loaded on first use so importing this module never needs a database. */
async function db() {
  if (!process.env.DATABASE_URL) throw new Error('DATABASE_URL is not set');
  return (await import('@/lib/db')).sql;
}

/** Makes sure the platform tables exist and the demo tenant has its default rows. Idempotent. */
export const ensureCostingSchema = createSchemaEnsurer(COSTING_SCHEMA_NAME, COSTING_DDL, ensurePlatformSchema);

type Row = Record<string, unknown>;
const iso = (v: unknown): string | null => (v === null || v === undefined ? null : new Date(v as string | Date).toISOString());
const json = (v: unknown): Record<string, unknown> => {
  if (typeof v === 'string') {
    try {
      return JSON.parse(v) as Record<string, unknown>;
    } catch {
      return {};
    }
  }
  return v && typeof v === 'object' ? (v as Record<string, unknown>) : {};
};

function toTariff(r: Row): Tariff | null {
  const parsed = TariffSchema.safeParse({
    id: r.id, tenantId: r.tenant_id, buildingId: r.building_id ?? null, kind: r.kind, name: r.name, rate: Number(r.rate), unit: r.unit,
    currency: r.currency, structure: json(r.structure), origin: r.origin, source: r.source ?? null,
    effectiveFrom: iso(r.effective_from), effectiveTo: iso(r.effective_to), updatedAt: iso(r.updated_at),
  });
  return parsed.success ? parsed.data : null;
}

function toAssumption(r: Row): CostAssumption | null {
  const parsed = CostAssumptionSchema.safeParse({
    id: r.id, tenantId: r.tenant_id, buildingId: r.building_id ?? null, key: r.key, label: r.label,
    value: Number(r.value), low: Number(r.low), high: Number(r.high), unit: r.unit, origin: r.origin,
    source: r.source ?? null, notes: r.notes ?? null, updatedAt: iso(r.updated_at),
  });
  return parsed.success ? parsed.data : null;
}

export const pgCostStore: CostStore = {
  async listTariffs(tenantId) {
    const sql = await db();
    await ensureCostingSchema();
    const rows = (await sql`SELECT * FROM tariffs WHERE tenant_id = ${tenantId} ORDER BY id`) as Row[];
    return rows.flatMap((r) => toTariff(r) ?? []);
  },

  async listAssumptions(tenantId) {
    const sql = await db();
    await ensureCostingSchema();
    const rows = (await sql`SELECT * FROM cost_assumptions WHERE tenant_id = ${tenantId} ORDER BY key`) as Row[];
    return rows.flatMap((r) => toAssumption(r) ?? []);
  },

  async upsertTariff(t) {
    const sql = await db();
    await ensureCostingSchema();
    const rows = (await sql`
      INSERT INTO tariffs (id, tenant_id, building_id, kind, name, rate, unit, currency, structure, origin, source, effective_from, effective_to, updated_at)
      VALUES (${t.id}, ${t.tenantId}, ${t.buildingId}, ${t.kind}, ${t.name}, ${t.rate}, ${t.unit}, ${t.currency},
              ${JSON.stringify(t.structure ?? {})}::jsonb, ${t.origin}, ${t.source ?? null},
              ${t.effectiveFrom ?? null}::timestamptz, ${t.effectiveTo ?? null}::timestamptz, now())
      ON CONFLICT (id) DO UPDATE SET
        kind = EXCLUDED.kind, name = EXCLUDED.name, rate = EXCLUDED.rate, unit = EXCLUDED.unit, currency = EXCLUDED.currency,
        structure = EXCLUDED.structure, origin = EXCLUDED.origin, source = EXCLUDED.source,
        effective_from = EXCLUDED.effective_from, effective_to = EXCLUDED.effective_to, updated_at = now()
      WHERE tariffs.tenant_id = EXCLUDED.tenant_id
      RETURNING *`) as Row[];
    const stored = rows[0] ? toTariff(rows[0]) : null;
    if (!stored) throw new Error('Tariff was not stored');
    return stored;
  },

  async upsertAssumption(a) {
    const sql = await db();
    await ensureCostingSchema();
    const rows = (await sql`
      INSERT INTO cost_assumptions (id, tenant_id, building_id, key, label, value, low, high, unit, origin, source, notes, updated_at)
      VALUES (${a.id}, ${a.tenantId}, ${a.buildingId}, ${a.key}, ${a.label}, ${a.value}, ${a.low}, ${a.high}, ${a.unit},
              ${a.origin}, ${a.source ?? null}, ${a.notes ?? null}, now())
      ON CONFLICT (id) DO UPDATE SET
        label = EXCLUDED.label, value = EXCLUDED.value, low = EXCLUDED.low, high = EXCLUDED.high, unit = EXCLUDED.unit,
        origin = EXCLUDED.origin, source = EXCLUDED.source, notes = EXCLUDED.notes, updated_at = now()
      WHERE cost_assumptions.tenant_id = EXCLUDED.tenant_id
      RETURNING *`) as Row[];
    const stored = rows[0] ? toAssumption(rows[0]) : null;
    if (!stored) throw new Error('Assumption was not stored');
    return stored;
  },
};

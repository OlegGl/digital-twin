/**
 * Database statements of the costing feature. Pure (no database import), so
 * the list can be inspected in tests; applied by `ensureCostingSchema` in
 * ./pgStore.ts with the platform's machinery.
 *
 * The `tariffs` and `cost_assumptions` tables belong to the platform schema.
 * All this adds is the demo tenant's default rows — INSERT … ON CONFLICT DO
 * NOTHING, so it is additive, repeatable, and never overwrites a value an
 * administrator has changed. It runs against the production database on first use.
 */
import { DEMO_TENANT_ID } from '@/lib/platform';
import { defaultAssumptions, defaultTariffs } from './book';

/** SQL string literal. */
const q = (v: string | null | undefined): string => (v === null || v === undefined ? 'NULL' : `'${v.replace(/'/g, "''")}'`);
const n = (v: number): string => {
  if (!Number.isFinite(v)) throw new Error('Non-finite number in the costing seed');
  return String(v);
};

export function costingSeedStatements(tenantId: string = DEMO_TENANT_ID): string[] {
  const tariffs = defaultTariffs(tenantId).map((t) =>
    `(${q(t.id)}, ${q(t.tenantId)}, NULL, ${q(t.kind)}, ${q(t.name)}, ${n(t.rate)}, ${q(t.unit)}, ${q(t.currency)}, ${q(JSON.stringify(t.structure))}::jsonb, ${q(t.origin)}, ${q(t.source)})`);
  const assumptions = defaultAssumptions(tenantId).map((a) =>
    `(${q(a.id)}, ${q(a.tenantId)}, NULL, ${q(a.key)}, ${q(a.label)}, ${n(a.value)}, ${n(a.low)}, ${n(a.high)}, ${q(a.unit)}, ${q(a.origin)}, ${q(a.source)}, ${q(a.notes)})`);
  return [
    `INSERT INTO tariffs (id, tenant_id, building_id, kind, name, rate, unit, currency, structure, origin, source) VALUES\n${tariffs.join(',\n')}\nON CONFLICT DO NOTHING`,
    `INSERT INTO cost_assumptions (id, tenant_id, building_id, key, label, value, low, high, unit, origin, source, notes) VALUES\n${assumptions.join(',\n')}\nON CONFLICT DO NOTHING`,
  ];
}

export const COSTING_SCHEMA_NAME = 'costing';
export const COSTING_DDL: readonly string[] = costingSeedStatements();

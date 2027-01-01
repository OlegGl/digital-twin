/**
 * The mock maintenance system's own tables. SERVER ONLY. Kept apart from the
 * twin's `work_orders` mirror on purpose: this is "the other system's database".
 * Additive and idempotent, applied lazily like every other schema here.
 */
import { createSchemaEnsurer } from '@/lib/platform/server';
import type { MockOrder, MockStore } from './system';

export const MOCK_MAINTENANCE_DDL: readonly string[] = [
  `CREATE TABLE IF NOT EXISTS mock_maintenance_orders (
     id            TEXT PRIMARY KEY,
     customer_ref  TEXT NOT NULL,
     status        TEXT NOT NULL,
     body          JSONB NOT NULL,
     created_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
     updated_at    TIMESTAMPTZ NOT NULL DEFAULT now()
   )`,
  `CREATE INDEX IF NOT EXISTS idx_mock_maintenance_orders_customer ON mock_maintenance_orders (customer_ref, created_at DESC)`,
];

export const ensureMockMaintenanceTables = createSchemaEnsurer('maintenance-mock', MOCK_MAINTENANCE_DDL);

async function db() {
  if (!process.env.DATABASE_URL) throw new Error('DATABASE_URL is not set');
  const { sql } = await import('@/lib/db');
  await ensureMockMaintenanceTables();
  return sql;
}

const body = (row: Record<string, unknown>): MockOrder => (typeof row.body === 'string' ? JSON.parse(row.body) : row.body) as MockOrder;

export const pgMockStore: MockStore = {
  async insert(o) {
    const sql = await db();
    await sql`
      INSERT INTO mock_maintenance_orders (id, customer_ref, status, body, created_at, updated_at)
      VALUES (${o.id}, ${o.customerRef}, ${o.status}, ${JSON.stringify(o)}::jsonb, ${o.createdAt}::timestamptz, ${o.updatedAt}::timestamptz)
    `;
  },
  async save(o) {
    const sql = await db();
    await sql`
      UPDATE mock_maintenance_orders SET status = ${o.status}, body = ${JSON.stringify(o)}::jsonb, updated_at = ${o.updatedAt}::timestamptz
      WHERE id = ${o.id}
    `;
  },
  async get(id) {
    const sql = await db();
    const rows = (await sql`SELECT body FROM mock_maintenance_orders WHERE id = ${id}`) as Record<string, unknown>[];
    return rows[0] ? body(rows[0]) : null;
  },
  async list(customerRef) {
    const sql = await db();
    const rows = (await sql`
      SELECT body FROM mock_maintenance_orders WHERE customer_ref = ${customerRef} ORDER BY created_at DESC LIMIT 100
    `) as Record<string, unknown>[];
    return rows.map(body);
  },
  async remove(customerRef, ids) {
    if (ids.length === 0) return 0;
    const sql = await db();
    const rows = (await sql`
      DELETE FROM mock_maintenance_orders WHERE customer_ref = ${customerRef} AND id = ANY(${ids}) RETURNING id
    `) as Record<string, unknown>[];
    return rows.length;
  },
};

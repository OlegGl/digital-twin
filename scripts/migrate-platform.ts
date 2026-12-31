/**
 * Platform schema: tenants, users, sessions, audit trail, incidents, work
 * orders, integrations, tariffs, cost assumptions, and `tenant_id` on the
 * existing tenant-data tables. Idempotent and additive only — the same
 * statements the app applies lazily (src/lib/platform/schema.ts).
 *
 * Run: npx tsx scripts/migrate-platform.ts
 */
import { pool } from './db';
import { PLATFORM_DDL, PLATFORM_SCHEMA_NAME, TENANT_COLUMN_TABLES, migrationStatements } from '../src/lib/platform/schema';

type Client = { query(text: string): Promise<{ rows: Array<Record<string, unknown>> }> };

/**
 * Applies the platform schema in one transaction. Returns the existing tables
 * that were still missing (the alert registry is created by the app on first
 * use): while any is missing the run is not recorded as complete, so the app
 * finishes the job the first time it needs the schema.
 */
export async function migratePlatform(client: Client): Promise<string[]> {
  await client.query('BEGIN');
  try {
    const { rows } = await client.query(
      `SELECT t AS name FROM unnest(ARRAY[${TENANT_COLUMN_TABLES.map((t) => `'${t}'`).join(', ')}]) AS t WHERE to_regclass(t) IS NULL`,
    );
    const missing = rows.map((r) => String(r.name));
    const statements = migrationStatements(PLATFORM_SCHEMA_NAME, PLATFORM_DDL, { record: missing.length === 0 });
    for (const statement of statements) await client.query(statement);
    await client.query('COMMIT');
    return missing;
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  }
}

async function main() {
  const client = await pool.connect();
  try {
    const missing = await migratePlatform(client);
    console.log(`✅ Platform schema applied (${PLATFORM_DDL.length} statements)`);
    if (missing.length) console.log(`   (${missing.join(', ')} not created yet — the app adds their tenant column on first use)`);
  } catch (err) {
    console.error('❌ Platform migration failed:', err);
    process.exitCode = 1;
  } finally {
    client.release();
    await pool.end();
  }
}

if (process.argv[1] && /migrate-platform\.[cm]?[jt]s$/.test(process.argv[1])) main();

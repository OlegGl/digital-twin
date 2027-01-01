/**
 * Identity schema and the demo personas: `login_attempts`, `simulation_runs`,
 * and the three built-in demo users (Admin, Property manager, Technician) in
 * the demo tenant. Idempotent and additive only — the same statements the app
 * applies lazily on first sign-in (src/lib/auth/schema.ts). The personas have
 * no password; they are reached through the demo buttons on the sign-in page.
 *
 * Run: npx tsx scripts/migrate-auth.ts        (after scripts/migrate-platform.ts)
 */
import { pool } from './db';
import { migratePlatform } from './migrate-platform';
import { AUTH_DDL, AUTH_SCHEMA_NAME } from '../src/lib/auth/schema';
import { DEMO_PERSONAS } from '../src/lib/auth/personas';
import { migrationStatements } from '../src/lib/platform/schema';

async function main() {
  const client = await pool.connect();
  try {
    await migratePlatform(client);
    await client.query('BEGIN');
    try {
      for (const statement of migrationStatements(AUTH_SCHEMA_NAME, AUTH_DDL)) await client.query(statement);
      await client.query('COMMIT');
    } catch (err) {
      await client.query('ROLLBACK');
      throw err;
    }
    console.log(`✅ Identity schema applied; demo personas: ${DEMO_PERSONAS.map((p) => `${p.label} (${p.role})`).join(', ')}`);
  } catch (err) {
    console.error('❌ Identity migration failed:', err);
    process.exitCode = 1;
  } finally {
    client.release();
    await pool.end();
  }
}

main();

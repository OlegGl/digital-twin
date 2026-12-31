/**
 * Database side of the platform layer. SERVER ONLY.
 *
 * Follows the monitoring store's pattern (`src/lib/monitoring/pgStore.ts`):
 * tables are ensured lazily, once per server instance, with idempotent
 * statements — there is no deploy-time migration step on the hosting we use.
 */
import type { AuditEvent, AuditSink } from './audit';
import { createAuditRecorder } from './audit';
import {
  PLATFORM_DDL,
  PLATFORM_SCHEMA_NAME,
  appliedVersionQuery,
  ddlFingerprint,
  migrationStatements,
} from './schema';

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** The Neon HTTP client, loaded on first use so importing this module never needs a database. */
async function db() {
  if (!process.env.DATABASE_URL) throw new Error('DATABASE_URL is not set');
  return (await import('@/lib/db')).sql;
}

/** Postgres "undefined_table". */
function isMissingTable(err: unknown): boolean {
  return typeof err === 'object' && err !== null && (err as { code?: unknown }).code === '42P01';
}

/**
 * Applies a list of idempotent statements once per server instance.
 *
 * First use costs one cheap SELECT when the list is already applied (the
 * usual case); otherwise the whole list runs in ONE transaction (one round
 * trip), with a lock timeout. Two instances racing can collide inside
 * Postgres, so a failure is retried once; a second failure is thrown and the
 * next call tries again.
 *
 * `before` runs ahead of the statements when they have to be applied — use it
 * to make sure tables this list alters exist.
 */
export function createSchemaEnsurer(
  name: string,
  statements: readonly string[],
  before?: () => Promise<void>,
): () => Promise<void> {
  const version = ddlFingerprint(statements);
  const apply = async () => {
    const sql = await db();
    try {
      const rows = await sql.query(appliedVersionQuery(name));
      if (rows[0]?.value === version) return;
    } catch (err) {
      if (!isMissingTable(err)) throw err;
    }
    if (before) await before();
    await sql.transaction(migrationStatements(name, statements).map((s) => sql.query(s)));
  };
  let ready: Promise<void> | null = null;
  return () => {
    if (!ready) {
      ready = apply()
        .catch(async () => {
          await sleep(200);
          await apply();
        })
        .catch((err) => {
          ready = null;
          throw err;
        });
    }
    return ready;
  };
}

/**
 * Makes sure the platform tables exist (tenants, users, sessions,
 * audit_events, incidents, incident_alerts, work_orders, work_order_notes,
 * integrations, tariffs, cost_assumptions) and that the existing tenant-data
 * tables carry `tenant_id`. Call it before any query against those tables:
 *
 *   await ensurePlatformSchema();
 *
 * Safe against a database that already holds data: additive only, see `./schema.ts`.
 */
export const ensurePlatformSchema = createSchemaEnsurer(PLATFORM_SCHEMA_NAME, PLATFORM_DDL, async () => {
  // The alert registry and the real-sensor list are created lazily elsewhere;
  // create them first so they get their tenant column now, not on a later cold start.
  const [{ ensureMonitoringTables }, { ensureRealSensorsTable }] = await Promise.all([
    import('@/lib/monitoring/pgStore'),
    import('@/lib/monitoring/seriesProvider'),
  ]);
  await Promise.all([ensureMonitoringTables(), ensureRealSensorsTable()]);
});

/** Writes audit events to `audit_events`. */
export const pgAuditSink: AuditSink = {
  async write(e: AuditEvent): Promise<void> {
    const sql = await db();
    await ensurePlatformSchema();
    await sql`
      INSERT INTO audit_events (id, tenant_id, at, actor_user_id, actor_label, actor_role, action,
                                target_type, target_id, building_id, detail, ip)
      VALUES (${e.id}, ${e.tenantId}, ${e.at}::timestamptz, ${e.actorUserId}, ${e.actorLabel}, ${e.actorRole},
              ${e.action}, ${e.targetType}, ${e.targetId}, ${e.buildingId}, ${JSON.stringify(e.detail)}::jsonb, ${e.ip})
    `;
  },
};

/**
 * Records an audit event. Never throws and never rejects: when the database is
 * unavailable the event is dropped with a console warning and null is returned,
 * so an audit failure cannot fail the action being audited.
 *
 *   await recordAudit({ session, action: 'incident.close', target: { type: 'incident', id }, buildingId });
 */
export const recordAudit = createAuditRecorder(pgAuditSink);

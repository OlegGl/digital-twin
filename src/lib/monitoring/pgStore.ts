/**
 * Postgres implementation of the alert registry and operator actions.
 *
 * Tables are created lazily on first use (production starts with none of
 * them), and every statement is idempotent so two cold instances can run the
 * DDL at the same time.
 */
import { randomUUID } from 'node:crypto';
import { sql } from '@/lib/db';
import { currentTenantId } from '@/lib/auth/tenantContext';
import { ensurePlatformSchema } from '@/lib/platform/db';
import type { StoredAction } from './assemble';
import { HISTORY_LIMIT, type AlertRecord, type MonitoringStore, type NewAction, type StoreState } from './store';
import type { Alert, AlertActionType } from './types';

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Run DDL once per server instance. Concurrent `CREATE … IF NOT EXISTS` from
 * two instances can still collide inside Postgres (duplicate catalog entry),
 * so a failure is retried once; a second failure is reported and the next
 * request tries again.
 */
function once(ddl: () => Promise<void>): () => Promise<void> {
  let ready: Promise<void> | null = null;
  return () => {
    if (!ready) {
      ready = ddl()
        .catch(async () => {
          await sleep(200);
          await ddl();
        })
        .catch((err) => {
          ready = null;
          throw err;
        });
    }
    return ready;
  };
}

export const ensureMonitoringTables = once(async () => {
  await sql`
    CREATE TABLE IF NOT EXISTS alerts (
      building_id TEXT NOT NULL,
      scope       TEXT NOT NULL DEFAULT '',
      id          TEXT NOT NULL,
      sensor_id   TEXT NOT NULL,
      fault_type  TEXT NOT NULL,
      severity    TEXT NOT NULL,
      condition   TEXT NOT NULL,
      workflow    TEXT NOT NULL DEFAULT 'new',
      started_at  TIMESTAMPTZ NOT NULL,
      detected_at TIMESTAMPTZ NOT NULL,
      cleared_at  TIMESTAMPTZ,
      snapshot    JSONB NOT NULL,
      baseline    JSONB,
      first_seen  TIMESTAMPTZ NOT NULL DEFAULT now(),
      updated_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
      PRIMARY KEY (building_id, scope, id)
    )
  `;
  await sql`
    CREATE TABLE IF NOT EXISTS alert_actions (
      id          TEXT PRIMARY KEY,
      building_id TEXT NOT NULL,
      alert_id    TEXT NOT NULL,
      action      TEXT NOT NULL,
      actor       TEXT NOT NULL,
      note        TEXT,
      scope       TEXT NOT NULL DEFAULT '',
      created_at  TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp()
    )
  `;
  await sql`ALTER TABLE alert_actions ADD COLUMN IF NOT EXISTS scope TEXT NOT NULL DEFAULT ''`;
  // Who really did it: the signed-in user's id beside the name typed into "Your name". Nullable, so a
  // catalogue-only change; existing rows and the system's own re-raise keep NULL. (Applied here, with
  // this store's other columns, rather than through `createSchemaEnsurer`: this store also runs on the
  // injected client of tests/auth-tenant.test.ts, where the platform's ensurer has no database.)
  await sql`ALTER TABLE alert_actions ADD COLUMN IF NOT EXISTS actor_user_id TEXT`;
  await sql`ALTER TABLE alerts ADD COLUMN IF NOT EXISTS peak DOUBLE PRECISION`;
  await sql`ALTER TABLE alerts ADD COLUMN IF NOT EXISTS trough DOUBLE PRECISION`;
  await sql`CREATE INDEX IF NOT EXISTS idx_alert_actions_scope ON alert_actions (building_id, scope, created_at)`;
  await sql`CREATE INDEX IF NOT EXISTS idx_alert_actions_alert ON alert_actions (alert_id, created_at)`;
  await sql`CREATE INDEX IF NOT EXISTS idx_alerts_listing ON alerts (building_id, scope, updated_at)`;
});

const iso = (v: unknown) => (v instanceof Date ? v.toISOString() : new Date(String(v)).toISOString());

function toAction(r: Record<string, unknown>): StoredAction {
  const scope = (r.scope as string) ?? '';
  return {
    id: r.id as string,
    alertId: r.alert_id as string,
    action: r.action as AlertActionType,
    actor: r.actor as string,
    ...(r.actor_user_id ? { actorUserId: r.actor_user_id as string } : {}),
    ...(r.note ? { note: r.note as string } : {}),
    createdAt: iso(r.created_at),
    scope,
    simulated: scope !== '',
  };
}

function toRecord(r: Record<string, unknown>): AlertRecord {
  return {
    id: r.id as string,
    buildingId: r.building_id as string,
    scope: (r.scope as string) ?? '',
    sensorId: r.sensor_id as string,
    faultType: r.fault_type as AlertRecord['faultType'],
    severity: r.severity as AlertRecord['severity'],
    condition: r.condition as AlertRecord['condition'],
    workflow: r.workflow as AlertRecord['workflow'],
    startedAt: iso(r.started_at),
    detectedAt: iso(r.detected_at),
    ...(r.cleared_at ? { clearedAt: iso(r.cleared_at) } : {}),
    snapshot: r.snapshot as Alert,
    ...(Array.isArray(r.baseline) ? { baseline: r.baseline as Array<number | null> } : {}),
    ...(typeof r.peak === 'number' ? { peak: r.peak } : {}),
    ...(typeof r.trough === 'number' ? { trough: r.trough } : {}),
    firstSeen: iso(r.first_seen),
    updatedAt: iso(r.updated_at),
  };
}

/**
 * The tables above plus their `tenant_id` column (added by the platform schema).
 * Every statement below is filtered by the tenant of the request being served
 * (`currentTenantId()`; the demo tenant outside of a request), so one tenant
 * never reads or changes another's alerts or actions.
 */
const ensureTenantTables = () => ensureMonitoringTables().then(ensurePlatformSchema);

export const pgStore: MonitoringStore = {
  async load(buildingId: string, scopes: string[]): Promise<StoreState> {
    await ensureTenantTables();
    const tenantId = currentTenantId();
    const scopeJson = JSON.stringify(scopes);
    // One round trip: every open record, the most recent resolved ones, and their actions.
    const rows = await sql`
      WITH visible AS (
        SELECT * FROM alerts
        WHERE building_id = ${buildingId}
          AND tenant_id = ${tenantId}
          AND scope IN (SELECT jsonb_array_elements_text(${scopeJson}::jsonb))
      ),
      r AS (
        (SELECT * FROM visible WHERE workflow <> 'resolved' ORDER BY updated_at DESC LIMIT 500)
        UNION ALL
        (SELECT * FROM visible WHERE workflow = 'resolved' ORDER BY updated_at DESC LIMIT ${HISTORY_LIMIT})
      )
      SELECT
        (SELECT coalesce(jsonb_agg(to_jsonb(r)), '[]'::jsonb) FROM r) AS records,
        (SELECT coalesce(jsonb_agg(to_jsonb(a) ORDER BY a.created_at, a.id), '[]'::jsonb)
           FROM alert_actions a
          WHERE a.building_id = ${buildingId}
            AND a.tenant_id = ${tenantId}
            AND (a.alert_id, a.scope) IN (SELECT id, scope FROM r)) AS actions
    `;
    const row = rows[0] ?? {};
    return {
      records: ((row.records as Record<string, unknown>[]) ?? []).map(toRecord),
      actions: ((row.actions as Record<string, unknown>[]) ?? []).map(toAction),
    };
  },

  async saveRecords(records: AlertRecord[]): Promise<void> {
    if (records.length === 0) return;
    await ensureTenantTables();
    const tenantId = currentTenantId();
    const rows = records.map((r) => ({
      building_id: r.buildingId, scope: r.scope, id: r.id, sensor_id: r.sensorId, fault_type: r.faultType,
      severity: r.severity, condition: r.condition, workflow: r.workflow,
      started_at: r.startedAt, detected_at: r.detectedAt, cleared_at: r.clearedAt ?? null,
      snapshot: { ...r.snapshot, actions: [], workflow: 'new' }, baseline: r.baseline ?? null,
      peak: r.peak ?? null, trough: r.trough ?? null,
    }));
    // Workflow is owned by the action path and the baseline by the first
    // detection: an update never overwrites either.
    await sql`
      INSERT INTO alerts (building_id, scope, id, sensor_id, fault_type, severity, condition, workflow,
                          started_at, detected_at, cleared_at, snapshot, baseline, peak, trough, tenant_id)
      SELECT x.building_id, x.scope, x.id, x.sensor_id, x.fault_type, x.severity, x.condition, x.workflow,
             x.started_at, x.detected_at, x.cleared_at, x.snapshot, x.baseline, x.peak, x.trough, ${tenantId}
      FROM jsonb_to_recordset(${JSON.stringify(rows)}::jsonb)
        AS x(building_id text, scope text, id text, sensor_id text, fault_type text, severity text, condition text,
             workflow text, started_at timestamptz, detected_at timestamptz, cleared_at timestamptz,
             snapshot jsonb, baseline jsonb, peak float8, trough float8)
      ON CONFLICT (building_id, scope, id) DO UPDATE
        SET severity = EXCLUDED.severity,
            condition = EXCLUDED.condition,
            cleared_at = EXCLUDED.cleared_at,
            snapshot = EXCLUDED.snapshot,
            baseline = COALESCE(alerts.baseline, EXCLUDED.baseline),
            peak = GREATEST(alerts.peak, EXCLUDED.peak),
            trough = LEAST(alerts.trough, EXCLUDED.trough),
            updated_at = now()
        WHERE alerts.tenant_id = EXCLUDED.tenant_id
    `;
  },

  async addAction(input: NewAction): Promise<StoredAction> {
    await ensureTenantTables();
    const tenantId = currentTenantId();
    const [inserted] = await sql.transaction([
      sql`
        INSERT INTO alert_actions (id, building_id, alert_id, action, actor, note, scope, tenant_id, actor_user_id)
        VALUES (${randomUUID()}, ${input.buildingId}, ${input.alertId}, ${input.action}, ${input.actor},
                ${input.note ?? null}, ${input.scope}, ${tenantId}, ${input.actorUserId ?? null})
        RETURNING id, alert_id, action, actor, note, scope, created_at, actor_user_id
      `,
      sql`
        UPDATE alerts SET workflow = ${input.workflow}, updated_at = now()
        WHERE building_id = ${input.buildingId} AND scope = ${input.scope} AND id = ${input.alertId} AND tenant_id = ${tenantId}
      `,
    ]);
    return toAction((inserted as Record<string, unknown>[])[0]);
  },

  async addActionUnlessActedSince(input: NewAction, since: string): Promise<StoredAction | null> {
    await ensureTenantTables();
    const tenantId = currentTenantId();
    // One statement: the insert happens only while no later action exists, and
    // the advisory lock makes concurrent callers for the same alert take turns.
    const lockKey = `${input.buildingId}|${input.scope}|${input.alertId}`;
    const [, inserted] = await sql.transaction([
      sql`SELECT pg_advisory_xact_lock(hashtextextended(${lockKey}, 0))`,
      sql`
        INSERT INTO alert_actions (id, building_id, alert_id, action, actor, note, scope, tenant_id, actor_user_id)
        SELECT ${randomUUID()}, ${input.buildingId}, ${input.alertId}, ${input.action}, ${input.actor},
               ${input.note ?? null}, ${input.scope}, ${tenantId}, ${input.actorUserId ?? null}
        WHERE NOT EXISTS (
          SELECT 1 FROM alert_actions
          WHERE building_id = ${input.buildingId} AND scope = ${input.scope} AND alert_id = ${input.alertId}
            AND tenant_id = ${tenantId}
            -- the given time is cut to milliseconds, the stored one is finer
            AND created_at >= ${since}::timestamptz + interval '1 millisecond'
        )
        RETURNING id, alert_id, action, actor, note, scope, created_at, actor_user_id
      `,
    ]);
    const row = (inserted as Record<string, unknown>[])[0];
    if (!row) return null;
    await sql`
      UPDATE alerts SET workflow = ${input.workflow}, updated_at = now()
      WHERE building_id = ${input.buildingId} AND scope = ${input.scope} AND id = ${input.alertId} AND tenant_id = ${tenantId}
    `;
    return toAction(row);
  },

  async purgeSimulated(before: Date): Promise<void> {
    await ensureTenantTables();
    const tenantId = currentTenantId();
    const cutoff = before.toISOString();
    await sql.transaction([
      sql`DELETE FROM alert_actions WHERE tenant_id = ${tenantId} AND scope <> '' AND created_at < ${cutoff}::timestamptz
            AND (building_id, scope, alert_id) NOT IN (SELECT building_id, scope, id FROM alerts WHERE tenant_id = ${tenantId} AND updated_at >= ${cutoff}::timestamptz)`,
      sql`DELETE FROM alerts WHERE tenant_id = ${tenantId} AND scope <> '' AND updated_at < ${cutoff}::timestamptz`,
    ]);
  },
};

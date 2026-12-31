/**
 * The platform's database schema as a list of idempotent, ADDITIVE-ONLY
 * statements. Pure data — no database import — so the app (`./db.ts`) and the
 * scripts (`scripts/migrate-platform.ts`) run exactly the same thing.
 *
 * Rules (this runs against the production database on first use):
 *  - only `CREATE TABLE IF NOT EXISTS`, `CREATE INDEX IF NOT EXISTS`,
 *    `ADD COLUMN IF NOT EXISTS` (nullable, or NOT NULL with a CONSTANT default —
 *    a catalogue-only change in Postgres 11+, no table rewrite), and
 *    `INSERT … ON CONFLICT DO NOTHING` for seed rows;
 *  - never DROP, RENAME, ALTER TYPE, UPDATE or DELETE existing data;
 *  - a column added to a table that already exists is guarded so the ALTER
 *    (and its brief exclusive lock) only happens while the column is missing;
 *  - ids are TEXT (the app generates UUIDs), times are TIMESTAMPTZ.
 *
 * A team that needs more tables keeps them in its own directory and applies
 * them with `createSchemaEnsurer` from `./db.ts`, under the same rules.
 */
import { DEMO_TENANT, DEMO_TENANT_ID, DEMO_USER } from './tenant';

/**
 * Existing tables that hold tenant data and get a `tenant_id` column
 * (NOT NULL DEFAULT the demo tenant, so every existing row and every existing
 * INSERT keeps working unchanged).
 *
 * Not included on purpose:
 *  - floors, sensors, system_nodes, system_pipes: owned through `building_id`;
 *  - sensor_readings: the one large, hot table (a TimescaleDB hypertable). Its
 *    tenant is derived through sensor → building; adding a column would take an
 *    exclusive lock on the hypertable and every chunk for no query benefit.
 */
export const TENANT_COLUMN_TABLES = ['buildings', 'alerts', 'alert_actions', 'real_sensors'] as const;

const q = (s: string) => `'${s.replace(/'/g, "''")}'`;

/** Adds `tenant_id` to an existing table, only if the table exists and the column does not. */
function addTenantColumn(table: string): string {
  return `
DO $$
BEGIN
  IF to_regclass(${q(table)}) IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM pg_attribute
    WHERE attrelid = to_regclass(${q(table)}) AND attname = 'tenant_id' AND NOT attisdropped
  ) THEN
    ALTER TABLE ${table} ADD COLUMN IF NOT EXISTS tenant_id TEXT NOT NULL DEFAULT ${q(DEMO_TENANT_ID)};
  END IF;
END
$$`;
}

export const PLATFORM_DDL: readonly string[] = [
  // ── Identity ────────────────────────────────────────────────────────────
  `CREATE TABLE IF NOT EXISTS tenants (
     id          TEXT PRIMARY KEY,
     name        TEXT NOT NULL,
     slug        TEXT NOT NULL UNIQUE,
     created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
   )`,
  `CREATE TABLE IF NOT EXISTS users (
     id               TEXT PRIMARY KEY,
     tenant_id        TEXT NOT NULL REFERENCES tenants(id),
     email            TEXT NOT NULL,
     name             TEXT NOT NULL,
     role             TEXT NOT NULL DEFAULT 'viewer',
     status           TEXT NOT NULL DEFAULT 'active',
     password_hash    TEXT,
     auth_provider    TEXT NOT NULL DEFAULT 'password',
     external_subject TEXT,
     created_at       TIMESTAMPTZ NOT NULL DEFAULT now(),
     updated_at       TIMESTAMPTZ NOT NULL DEFAULT now(),
     last_login_at    TIMESTAMPTZ
   )`,
  `CREATE UNIQUE INDEX IF NOT EXISTS idx_users_email ON users (lower(email))`,
  `CREATE INDEX IF NOT EXISTS idx_users_tenant ON users (tenant_id)`,
  `CREATE TABLE IF NOT EXISTS sessions (
     id            TEXT PRIMARY KEY,
     token_hash    TEXT NOT NULL UNIQUE,
     user_id       TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
     tenant_id     TEXT NOT NULL REFERENCES tenants(id),
     created_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
     expires_at    TIMESTAMPTZ NOT NULL,
     last_seen_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
     revoked_at    TIMESTAMPTZ,
     ip            TEXT,
     user_agent    TEXT
   )`,
  `CREATE INDEX IF NOT EXISTS idx_sessions_user ON sessions (user_id)`,
  `CREATE INDEX IF NOT EXISTS idx_sessions_expires ON sessions (expires_at)`,

  // ── Audit trail ─────────────────────────────────────────────────────────
  `CREATE TABLE IF NOT EXISTS audit_events (
     id             TEXT PRIMARY KEY,
     tenant_id      TEXT NOT NULL,
     at             TIMESTAMPTZ NOT NULL DEFAULT now(),
     actor_user_id  TEXT,
     actor_label    TEXT NOT NULL,
     actor_role     TEXT,
     action         TEXT NOT NULL,
     target_type    TEXT NOT NULL,
     target_id      TEXT,
     building_id    TEXT,
     detail         JSONB NOT NULL DEFAULT '{}',
     ip             TEXT
   )`,
  `CREATE INDEX IF NOT EXISTS idx_audit_events_tenant_at ON audit_events (tenant_id, at DESC)`,
  `CREATE INDEX IF NOT EXISTS idx_audit_events_target ON audit_events (tenant_id, target_type, target_id)`,

  // ── Incidents ───────────────────────────────────────────────────────────
  `CREATE TABLE IF NOT EXISTS incidents (
     id                      TEXT PRIMARY KEY,
     tenant_id               TEXT NOT NULL REFERENCES tenants(id),
     building_id             TEXT NOT NULL,
     scope                   TEXT NOT NULL DEFAULT '',
     title                   TEXT NOT NULL,
     summary                 TEXT,
     severity                TEXT NOT NULL,
     status                  TEXT NOT NULL DEFAULT 'open',
     affected_sensor_ids     JSONB NOT NULL DEFAULT '[]',
     affected_equipment_ids  JSONB NOT NULL DEFAULT '[]',
     cost_estimate           JSONB,
     work_order_id           TEXT,
     opened_at               TIMESTAMPTZ NOT NULL DEFAULT now(),
     updated_at              TIMESTAMPTZ NOT NULL DEFAULT now(),
     closed_at               TIMESTAMPTZ
   )`,
  `CREATE INDEX IF NOT EXISTS idx_incidents_listing ON incidents (tenant_id, building_id, scope, status, updated_at DESC)`,
  `CREATE TABLE IF NOT EXISTS incident_alerts (
     incident_id  TEXT NOT NULL REFERENCES incidents(id) ON DELETE CASCADE,
     building_id  TEXT NOT NULL,
     scope        TEXT NOT NULL DEFAULT '',
     alert_id     TEXT NOT NULL,
     added_at     TIMESTAMPTZ NOT NULL DEFAULT now(),
     PRIMARY KEY (incident_id, alert_id)
   )`,
  `CREATE INDEX IF NOT EXISTS idx_incident_alerts_alert ON incident_alerts (building_id, scope, alert_id)`,

  // ── Work orders (mirror of the external maintenance system) ─────────────
  `CREATE TABLE IF NOT EXISTS work_orders (
     id                    TEXT PRIMARY KEY,
     tenant_id             TEXT NOT NULL REFERENCES tenants(id),
     building_id           TEXT NOT NULL,
     incident_id           TEXT,
     external_system       TEXT NOT NULL,
     external_id           TEXT,
     external_url          TEXT,
     title                 TEXT NOT NULL,
     description           TEXT NOT NULL DEFAULT '',
     priority              TEXT NOT NULL DEFAULT 'normal',
     status                TEXT NOT NULL DEFAULT 'requested',
     assignee_user_id      TEXT,
     assignee_name         TEXT,
     assignee_external_id  TEXT,
     eta                   TIMESTAMPTZ,
     labour_hours          DOUBLE PRECISION,
     attachments           JSONB NOT NULL DEFAULT '[]',
     created_at            TIMESTAMPTZ NOT NULL DEFAULT now(),
     updated_at            TIMESTAMPTZ NOT NULL DEFAULT now(),
     completed_at          TIMESTAMPTZ,
     synced_at             TIMESTAMPTZ
   )`,
  `CREATE UNIQUE INDEX IF NOT EXISTS idx_work_orders_external ON work_orders (tenant_id, external_system, external_id) WHERE external_id IS NOT NULL`,
  `CREATE INDEX IF NOT EXISTS idx_work_orders_listing ON work_orders (tenant_id, building_id, status, updated_at DESC)`,
  `CREATE INDEX IF NOT EXISTS idx_work_orders_incident ON work_orders (incident_id)`,
  `CREATE INDEX IF NOT EXISTS idx_work_orders_assignee ON work_orders (tenant_id, assignee_user_id)`,
  `CREATE TABLE IF NOT EXISTS work_order_notes (
     id              TEXT PRIMARY KEY,
     work_order_id   TEXT NOT NULL REFERENCES work_orders(id) ON DELETE CASCADE,
     tenant_id       TEXT NOT NULL,
     author          TEXT NOT NULL,
     author_user_id  TEXT,
     body            TEXT NOT NULL,
     source          TEXT NOT NULL DEFAULT 'twin',
     external_id     TEXT,
     created_at      TIMESTAMPTZ NOT NULL DEFAULT now()
   )`,
  `CREATE INDEX IF NOT EXISTS idx_work_order_notes_order ON work_order_notes (work_order_id, created_at)`,
  `CREATE UNIQUE INDEX IF NOT EXISTS idx_work_order_notes_external ON work_order_notes (work_order_id, external_id) WHERE external_id IS NOT NULL`,

  // ── Integrations ────────────────────────────────────────────────────────
  `CREATE TABLE IF NOT EXISTS integrations (
     id                        TEXT PRIMARY KEY,
     tenant_id                 TEXT NOT NULL REFERENCES tenants(id),
     building_id               TEXT,
     kind                      TEXT NOT NULL,
     name                      TEXT NOT NULL,
     direction                 TEXT NOT NULL DEFAULT 'read',
     status                    TEXT NOT NULL DEFAULT 'pending',
     expected_cadence_seconds  INTEGER,
     last_received_at          TIMESTAMPTZ,
     last_error                JSONB,
     config                    JSONB NOT NULL DEFAULT '{}',
     secret_ref                TEXT,
     created_at                TIMESTAMPTZ NOT NULL DEFAULT now(),
     updated_at                TIMESTAMPTZ NOT NULL DEFAULT now()
   )`,
  `CREATE INDEX IF NOT EXISTS idx_integrations_tenant ON integrations (tenant_id, kind)`,

  // ── Tariffs and cost assumptions ────────────────────────────────────────
  `CREATE TABLE IF NOT EXISTS tariffs (
     id              TEXT PRIMARY KEY,
     tenant_id       TEXT NOT NULL REFERENCES tenants(id),
     building_id     TEXT,
     kind            TEXT NOT NULL,
     name            TEXT NOT NULL,
     rate            DOUBLE PRECISION NOT NULL,
     unit            TEXT NOT NULL,
     currency        TEXT NOT NULL DEFAULT 'USD',
     structure       JSONB NOT NULL DEFAULT '{}',
     origin          TEXT NOT NULL DEFAULT 'configured',
     source          TEXT,
     effective_from  TIMESTAMPTZ,
     effective_to    TIMESTAMPTZ,
     updated_at      TIMESTAMPTZ NOT NULL DEFAULT now()
   )`,
  `CREATE INDEX IF NOT EXISTS idx_tariffs_tenant ON tariffs (tenant_id, kind)`,
  `CREATE TABLE IF NOT EXISTS cost_assumptions (
     id           TEXT PRIMARY KEY,
     tenant_id    TEXT NOT NULL REFERENCES tenants(id),
     building_id  TEXT,
     key          TEXT NOT NULL,
     label        TEXT NOT NULL,
     value        DOUBLE PRECISION NOT NULL,
     low          DOUBLE PRECISION NOT NULL,
     high         DOUBLE PRECISION NOT NULL,
     unit         TEXT NOT NULL,
     origin       TEXT NOT NULL DEFAULT 'configured',
     source       TEXT,
     notes        TEXT,
     updated_at   TIMESTAMPTZ NOT NULL DEFAULT now()
   )`,
  `CREATE UNIQUE INDEX IF NOT EXISTS idx_cost_assumptions_key ON cost_assumptions (tenant_id, key, coalesce(building_id, ''))`,

  // ── Seed: the one demo tenant and its placeholder administrator ─────────
  `INSERT INTO tenants (id, name, slug) VALUES (${q(DEMO_TENANT.id)}, ${q(DEMO_TENANT.name)}, ${q(DEMO_TENANT.slug)})
   ON CONFLICT DO NOTHING`,
  // No password hash: this account cannot sign in. It exists so the placeholder session refers to a real row.
  `INSERT INTO users (id, tenant_id, email, name, role) VALUES
     (${q(DEMO_USER.id)}, ${q(DEMO_USER.tenantId)}, ${q(DEMO_USER.email)}, ${q(DEMO_USER.name)}, ${q(DEMO_USER.role)})
   ON CONFLICT DO NOTHING`,

  // ── tenant_id on the existing tenant-data tables ────────────────────────
  ...TENANT_COLUMN_TABLES.map(addTenantColumn),
];

/** Bookkeeping: which version of each statement list has been applied. */
export const META_DDL = `CREATE TABLE IF NOT EXISTS platform_meta (
  key         TEXT PRIMARY KEY,
  value       TEXT NOT NULL,
  updated_at  TIMESTAMPTZ NOT NULL DEFAULT now()
)`;

/**
 * Give up rather than queue behind a long-running query: an ALTER that waits
 * for its lock blocks every other query on that table while it waits. The
 * migration is simply retried on a later request.
 */
export const LOCK_TIMEOUT_SQL = `SET LOCAL lock_timeout = '3s'`;

/** A short, stable fingerprint of a statement list (FNV-1a). A changed list gets a new one. */
export function ddlFingerprint(statements: readonly string[]): string {
  let h = 0x811c9dc5;
  for (const s of statements) {
    for (let i = 0; i < s.length; i++) {
      h ^= s.charCodeAt(i);
      h = Math.imul(h, 0x01000193);
    }
    h ^= 0x1f;
    h = Math.imul(h, 0x01000193);
  }
  return `${statements.length}-${(h >>> 0).toString(16).padStart(8, '0')}`;
}

/**
 * The full statement sequence for one named schema, to be run IN ONE
 * TRANSACTION: lock timeout, bookkeeping table, the statements, and the record
 * that this version is applied.
 */
export function migrationStatements(name: string, statements: readonly string[], options: { record?: boolean } = {}): string[] {
  if (!/^[a-z][a-z0-9_-]*$/.test(name)) throw new Error(`Invalid schema name "${name}"`);
  const version = ddlFingerprint(statements);
  const run = [LOCK_TIMEOUT_SQL, META_DDL, ...statements];
  // `record: false` applies the statements without marking them applied, so the
  // next caller runs them again (used when a table to be altered does not exist yet).
  if (options.record === false) return run;
  return [
    ...run,
    `INSERT INTO platform_meta (key, value) VALUES (${q(`schema:${name}`)}, ${q(version)})
     ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = now()`,
  ];
}

/** The query that tells whether `statements` are already applied (one row, column `value`). */
export function appliedVersionQuery(name: string): string {
  return `SELECT value FROM platform_meta WHERE key = ${q(`schema:${name}`)}`;
}

export const PLATFORM_SCHEMA_NAME = 'platform';

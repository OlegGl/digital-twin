/**
 * Identity's own database statements, applied lazily with the platform's
 * machinery (`createSchemaEnsurer`) under the same rules: additive and
 * idempotent only — this runs against the production database on first use.
 *
 *  - `login_attempts`: failed sign-ins, for rate limiting (there is no
 *    always-on process, so the counter has to live in Postgres);
 *  - `simulation_runs`: fault-simulator runs started by someone allowed to
 *    (`simulator.run`), so other roles only ever see those;
 *  - the demo personas (the administrator already exists from the platform seed).
 */
import { DEMO_PERSONAS } from './personas';

export const AUTH_SCHEMA_NAME = 'auth';

const q = (s: string) => `'${s.replace(/'/g, "''")}'`;

export const AUTH_DDL: readonly string[] = [
  `CREATE TABLE IF NOT EXISTS login_attempts (
     id   BIGSERIAL PRIMARY KEY,
     key  TEXT NOT NULL,
     at   TIMESTAMPTZ NOT NULL DEFAULT now()
   )`,
  `CREATE INDEX IF NOT EXISTS idx_login_attempts_key_at ON login_attempts (key, at)`,
  `CREATE INDEX IF NOT EXISTS idx_login_attempts_at ON login_attempts (at)`,
  `CREATE TABLE IF NOT EXISTS simulation_runs (
     tenant_id    TEXT NOT NULL,
     run_id       TEXT NOT NULL,
     scenario_id  TEXT NOT NULL,
     building_id  TEXT,
     started_by   TEXT,
     started_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
     ended_at     TIMESTAMPTZ,
     PRIMARY KEY (tenant_id, run_id)
   )`,
  `INSERT INTO users (id, tenant_id, email, name, role) VALUES
     ${DEMO_PERSONAS.map((p) => `(${q(p.userId)}, ${q(p.tenantId)}, ${q(p.email)}, ${q(p.name)}, ${q(p.role)})`).join(',\n     ')}
   ON CONFLICT DO NOTHING`,
];

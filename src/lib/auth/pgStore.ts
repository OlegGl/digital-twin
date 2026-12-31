/** Postgres `AuthStore`. SERVER ONLY. Every statement on tenant data binds the tenant. */
import { createSchemaEnsurer, ensurePlatformSchema } from '@/lib/platform/db';
import type { Role, UserStatus } from '@/lib/platform';
import { AUTH_DDL, AUTH_SCHEMA_NAME } from './schema';
import { EmailTakenError, type AuthStore, type SessionRecord, type UserRecord } from './store';

/** The Neon HTTP client, loaded on first use so importing this module never needs a database. */
async function db() {
  if (!process.env.DATABASE_URL) throw new Error('DATABASE_URL is not set');
  return (await import('@/lib/db')).sql;
}

/** Tables of this module + the demo personas; the platform tables come first. */
export const ensureAuthSchema = createSchemaEnsurer(AUTH_SCHEMA_NAME, AUTH_DDL, ensurePlatformSchema);

const iso = (v: unknown): string => (v instanceof Date ? v.toISOString() : new Date(String(v)).toISOString());
const isoOrNull = (v: unknown): string | null => (v == null ? null : iso(v));

type Row = Record<string, unknown>;

const USER_COLUMNS = `u.id, u.tenant_id, t.name AS tenant_name, u.email, u.name, u.role, u.status, u.password_hash,
  u.auth_provider, u.external_subject, u.created_at, u.updated_at, u.last_login_at`;

function toUser(r: Row): UserRecord {
  return {
    id: r.id as string,
    tenantId: r.tenant_id as string,
    tenantName: r.tenant_name as string,
    email: r.email as string,
    name: r.name as string,
    role: r.role as Role,
    status: r.status as UserStatus,
    passwordHash: (r.password_hash as string | null) ?? null,
    authProvider: r.auth_provider as string,
    externalSubject: (r.external_subject as string | null) ?? null,
    createdAt: iso(r.created_at),
    updatedAt: iso(r.updated_at),
    lastLoginAt: isoOrNull(r.last_login_at),
  };
}

function toSession(r: Row): SessionRecord {
  return {
    id: r.session_id as string,
    tokenHash: r.token_hash as string,
    userId: r.user_id as string,
    tenantId: r.session_tenant_id as string,
    createdAt: iso(r.session_created_at),
    expiresAt: iso(r.expires_at),
    lastSeenAt: iso(r.last_seen_at),
    revokedAt: isoOrNull(r.revoked_at),
    ip: (r.ip as string | null) ?? null,
    userAgent: (r.user_agent as string | null) ?? null,
  };
}

const SESSION_COLUMNS = `s.id AS session_id, s.token_hash, s.user_id, s.tenant_id AS session_tenant_id,
  s.created_at AS session_created_at, s.expires_at, s.last_seen_at, s.revoked_at, s.ip, s.user_agent`;

const isUniqueViolation = (err: unknown) => typeof err === 'object' && err !== null && (err as { code?: unknown }).code === '23505';

export const pgAuthStore: AuthStore = {
  ready: ensureAuthSchema,

  async findUserByEmail(email) {
    const sql = await db();
    const rows = await sql.query(
      `SELECT ${USER_COLUMNS} FROM users u JOIN tenants t ON t.id = u.tenant_id WHERE lower(u.email) = lower($1) LIMIT 1`,
      [email],
    );
    return rows[0] ? toUser(rows[0]) : null;
  },

  async findUserById(id) {
    const sql = await db();
    const rows = await sql.query(`SELECT ${USER_COLUMNS} FROM users u JOIN tenants t ON t.id = u.tenant_id WHERE u.id = $1`, [id]);
    return rows[0] ? toUser(rows[0]) : null;
  },

  async listUsers(tenantId, now) {
    const sql = await db();
    const rows = await sql.query(
      `SELECT ${USER_COLUMNS},
              (SELECT count(*)::int FROM sessions s
                WHERE s.user_id = u.id AND s.revoked_at IS NULL AND s.expires_at > $2::timestamptz) AS active_sessions
         FROM users u JOIN tenants t ON t.id = u.tenant_id
        WHERE u.tenant_id = $1
        ORDER BY lower(u.name), u.id`,
      [tenantId, now],
    );
    return rows.map((r) => ({ ...toUser(r), activeSessions: Number(r.active_sessions) || 0 }));
  },

  async countUsers(tenantId) {
    const sql = await db();
    const rows = await sql.query(`SELECT count(*)::int AS n FROM users WHERE tenant_id = $1`, [tenantId]);
    return Number(rows[0]?.n) || 0;
  },

  async insertUser(u) {
    const sql = await db();
    try {
      await sql.query(
        `INSERT INTO users (id, tenant_id, email, name, role, status, password_hash, auth_provider, external_subject)
         VALUES ($1, $2, lower($3), $4, $5, $6, $7, $8, $9)`,
        [u.id, u.tenantId, u.email, u.name, u.role, u.status, u.passwordHash, u.authProvider ?? 'password', u.externalSubject ?? null],
      );
    } catch (err) {
      if (isUniqueViolation(err)) throw new EmailTakenError();
      throw err;
    }
    const created = await this.findUserById(u.id);
    if (!created) throw new Error('User was not stored');
    return created;
  },

  async updateUser(tenantId, id, patch, now) {
    const sql = await db();
    // Each column keeps its value unless the patch names it ($n::boolean says whether it does).
    const rows = await sql.query(
      `UPDATE users SET
          name          = CASE WHEN $3::boolean THEN $4 ELSE name END,
          role          = CASE WHEN $5::boolean THEN $6 ELSE role END,
          status        = CASE WHEN $7::boolean THEN $8 ELSE status END,
          password_hash = CASE WHEN $9::boolean THEN $10 ELSE password_hash END,
          last_login_at = CASE WHEN $11::boolean THEN $12::timestamptz ELSE last_login_at END,
          updated_at    = $13::timestamptz
        WHERE tenant_id = $1 AND id = $2
        RETURNING id`,
      [
        tenantId, id,
        patch.name !== undefined, patch.name ?? null,
        patch.role !== undefined, patch.role ?? null,
        patch.status !== undefined, patch.status ?? null,
        patch.passwordHash !== undefined, patch.passwordHash ?? null,
        patch.lastLoginAt !== undefined, patch.lastLoginAt ?? null,
        now,
      ],
    );
    return rows[0] ? this.findUserById(id) : null;
  },

  async insertSession(s) {
    const sql = await db();
    // The same round trip removes sessions that ended more than a week ago: there is no
    // scheduled job to do it, and a sign-in is the natural moment (uses idx_sessions_expires).
    await sql.transaction([
      sql.query(
        `INSERT INTO sessions (id, token_hash, user_id, tenant_id, created_at, expires_at, last_seen_at, ip, user_agent)
         VALUES ($1, $2, $3, $4, $5::timestamptz, $6::timestamptz, $7::timestamptz, $8, $9)`,
        [s.id, s.tokenHash, s.userId, s.tenantId, s.createdAt, s.expiresAt, s.lastSeenAt, s.ip, s.userAgent],
      ),
      sql.query(`DELETE FROM sessions WHERE expires_at < $1::timestamptz - interval '7 days'`, [s.createdAt]),
    ]);
  },

  async findSessionByTokenHash(tokenHash) {
    const sql = await db();
    const rows = await sql.query(
      `SELECT ${SESSION_COLUMNS}, ${USER_COLUMNS}
         FROM sessions s JOIN users u ON u.id = s.user_id JOIN tenants t ON t.id = u.tenant_id
        WHERE s.token_hash = $1 LIMIT 1`,
      [tokenHash],
    );
    return rows[0] ? { session: toSession(rows[0]), user: toUser(rows[0]) } : null;
  },

  async touchSession(id, lastSeenAt, expiresAt) {
    const sql = await db();
    await sql.query(`UPDATE sessions SET last_seen_at = $2::timestamptz, expires_at = $3::timestamptz WHERE id = $1 AND revoked_at IS NULL`, [
      id, lastSeenAt, expiresAt,
    ]);
  },

  async revokeSessionByTokenHash(tokenHash, now) {
    const sql = await db();
    const rows = await sql.query(
      `UPDATE sessions SET revoked_at = $2::timestamptz
        WHERE token_hash = $1 AND revoked_at IS NULL AND expires_at > $2::timestamptz
        RETURNING token_hash`,
      [tokenHash, now],
    );
    return rows[0] ? this.findSessionByTokenHash(tokenHash) : null;
  },

  async revokeUserSessions(userId, now, exceptSessionId) {
    const sql = await db();
    const rows = await sql.query(
      `UPDATE sessions SET revoked_at = $2::timestamptz
        WHERE user_id = $1 AND revoked_at IS NULL AND expires_at > $2::timestamptz AND id <> $3
        RETURNING id`,
      [userId, now, exceptSessionId ?? ''],
    );
    return rows.length;
  },

  async countFailures(keys, since) {
    const out: Record<string, number> = Object.fromEntries(keys.map((k) => [k, 0]));
    if (keys.length === 0) return out;
    const sql = await db();
    const rows = await sql.query(
      `SELECT key, count(*)::int AS n FROM login_attempts
        WHERE key IN (SELECT jsonb_array_elements_text($1::jsonb)) AND at >= $2::timestamptz
        GROUP BY key`,
      [JSON.stringify(keys), since],
    );
    for (const r of rows) out[r.key as string] = Number(r.n) || 0;
    return out;
  },

  async recordFailure(keys, at) {
    if (keys.length === 0) return;
    const sql = await db();
    // The same round trip drops this table's own rows that are too old to count (there is no scheduled purge).
    await sql.transaction([
      sql.query(`INSERT INTO login_attempts (key, at) SELECT x, $2::timestamptz FROM jsonb_array_elements_text($1::jsonb) AS x`, [
        JSON.stringify(keys), at,
      ]),
      sql.query(`DELETE FROM login_attempts WHERE at < $1::timestamptz - interval '1 day'`, [at]),
    ]);
  },

  async clearFailures(key) {
    const sql = await db();
    await sql.query(`DELETE FROM login_attempts WHERE key = $1`, [key]);
  },

  async registerSimulationRuns(tenantId, runs) {
    if (runs.length === 0) return [];
    const sql = await db();
    const rows = await sql.query(
      `INSERT INTO simulation_runs (tenant_id, run_id, scenario_id, building_id, started_by, ended_at)
       SELECT $1, x.run_id, x.scenario_id, x.building_id, x.started_by, x.ended_at
         FROM jsonb_to_recordset($2::jsonb) AS x(run_id text, scenario_id text, building_id text, started_by text, ended_at timestamptz)
       ON CONFLICT (tenant_id, run_id) DO NOTHING
       RETURNING run_id`,
      [tenantId, JSON.stringify(runs.map((r) => ({ run_id: r.runId, scenario_id: r.scenarioId, building_id: r.buildingId, started_by: r.startedBy, ended_at: r.endedAt })))],
    );
    return rows.map((r) => r.run_id as string);
  },

  async endSimulationRuns(tenantId, runs) {
    if (runs.length === 0) return [];
    const sql = await db();
    const rows = await sql.query(
      `UPDATE simulation_runs r SET ended_at = x.ended_at
         FROM jsonb_to_recordset($2::jsonb) AS x(run_id text, ended_at timestamptz)
        WHERE r.tenant_id = $1 AND r.run_id = x.run_id AND r.ended_at IS NULL
        RETURNING r.run_id`,
      [tenantId, JSON.stringify(runs.map((r) => ({ run_id: r.runId, ended_at: r.endedAt })))],
    );
    return rows.map((r) => r.run_id as string);
  },

  async knownSimulationRuns(tenantId, runIds) {
    if (runIds.length === 0) return new Set();
    const sql = await db();
    const rows = await sql.query(
      `SELECT run_id FROM simulation_runs WHERE tenant_id = $1 AND run_id IN (SELECT jsonb_array_elements_text($2::jsonb))`,
      [tenantId, JSON.stringify(runIds)],
    );
    return new Set(rows.map((r) => r.run_id as string));
  },
};

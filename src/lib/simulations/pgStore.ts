/**
 * Postgres implementation of `SimulationStore`. SERVER ONLY.
 *
 * Every query binds the tenant. Tables are ensured lazily
 * (`ensureSimulationTables`, which first ensures the platform schema). The
 * database client is loaded on first use, so importing this module never needs
 * a database.
 */
import { ensureSimulationTables } from './schema';
import type { SimulationPatch, SimulationRecord, SimulationStore, StoredRun } from './store';
import type { RunHeader, Simulation, SimulationConfig, SimulationResult } from './types';

type Row = Record<string, unknown>;

async function db() {
  if (!process.env.DATABASE_URL) throw new Error('DATABASE_URL is not set');
  const { sql } = await import('@/lib/db');
  await ensureSimulationTables();
  return sql;
}

const iso = (v: unknown): string => (v instanceof Date ? v.toISOString() : new Date(String(v)).toISOString());
const json = <T>(v: unknown): T => (typeof v === 'string' ? (JSON.parse(v) as T) : (v as T));

function simulationOf(r: Row): Simulation {
  const config = json<SimulationConfig>(r.config);
  return {
    id: String(r.id),
    tenantId: String(r.tenant_id),
    buildingId: String(r.building_id),
    name: String(r.name),
    description: String(r.description ?? ''),
    window: config.window,
    items: config.items,
    starterKey: (r.starter_key as string | null) ?? null,
    createdBy: String(r.created_by),
    createdAt: iso(r.created_at),
    updatedAt: iso(r.updated_at),
    lastRun: r.last_run == null ? null : json<RunHeader>(r.last_run),
  };
}

/** The starters as one JSON array for `jsonb_to_recordset`. */
const starterRows = (starters: SimulationRecord[]) =>
  JSON.stringify(starters.map((s) => ({
    id: s.id, name: s.name, description: s.description, starter_key: s.starterKey,
    config: { window: s.window, items: s.items }, created_by: s.createdBy, created_at: s.createdAt, updated_at: s.updatedAt,
  })));

export const pgSimulationStore: SimulationStore = {
  async list(tenantId, buildingId) {
    const sql = await db();
    const rows = await sql`
      SELECT s.*, (SELECT r.header FROM saved_simulation_runs r
                   WHERE r.simulation_id = s.id AND r.tenant_id = s.tenant_id
                   ORDER BY r.started_at DESC, r.id DESC LIMIT 1) AS last_run
      FROM saved_simulations s
      WHERE s.tenant_id = ${tenantId} AND s.building_id = ${buildingId}
      ORDER BY s.created_at, s.id
    `;
    return rows.map(simulationOf);
  },

  async get(tenantId, id) {
    const sql = await db();
    const rows = await sql`
      SELECT s.*, (SELECT r.header FROM saved_simulation_runs r
                   WHERE r.simulation_id = s.id AND r.tenant_id = s.tenant_id
                   ORDER BY r.started_at DESC, r.id DESC LIMIT 1) AS last_run
      FROM saved_simulations s
      WHERE s.tenant_id = ${tenantId} AND s.id = ${id}
    `;
    return rows[0] ? simulationOf(rows[0]) : null;
  },

  async insert(record) {
    const sql = await db();
    await sql`
      INSERT INTO saved_simulations (id, tenant_id, building_id, name, description, starter_key, config, created_by, created_at, updated_at)
      VALUES (${record.id}, ${record.tenantId}, ${record.buildingId}, ${record.name}, ${record.description}, ${record.starterKey},
              ${JSON.stringify({ window: record.window, items: record.items })}::jsonb, ${record.createdBy},
              ${record.createdAt}::timestamptz, ${record.updatedAt}::timestamptz)
    `;
  },

  async update(tenantId, id, patch: SimulationPatch) {
    const sql = await db();
    const rows = await sql`
      UPDATE saved_simulations
      SET name = ${patch.name}, description = ${patch.description},
          config = ${JSON.stringify({ window: patch.window, items: patch.items })}::jsonb,
          updated_at = ${patch.updatedAt}::timestamptz
      WHERE tenant_id = ${tenantId} AND id = ${id}
      RETURNING id
    `;
    return rows.length > 0;
  },

  async remove(tenantId, id) {
    const sql = await db();
    // The runs go with it (ON DELETE CASCADE).
    const rows = await sql`DELETE FROM saved_simulations WHERE tenant_id = ${tenantId} AND id = ${id} RETURNING id`;
    return rows.length > 0;
  },

  async seedStarters(tenantId, buildingId, starters) {
    const sql = await db();
    // One statement: the claim and the rows are written together or not at all,
    // and of two requests arriving together only one gets the claim.
    const rows = await sql`
      WITH claim AS (
        INSERT INTO saved_simulation_starters (tenant_id, building_id) VALUES (${tenantId}, ${buildingId})
        ON CONFLICT DO NOTHING
        RETURNING 1
      ), added AS (
        INSERT INTO saved_simulations (id, tenant_id, building_id, name, description, starter_key, config, created_by, created_at, updated_at)
        SELECT x.id, ${tenantId}, ${buildingId}, x.name, x.description, x.starter_key, x.config, x.created_by,
               x.created_at::timestamptz, x.updated_at::timestamptz
        FROM jsonb_to_recordset(${starterRows(starters)}::jsonb)
             AS x(id text, name text, description text, starter_key text, config jsonb, created_by text, created_at text, updated_at text)
        WHERE EXISTS (SELECT 1 FROM claim)
        ON CONFLICT DO NOTHING
        RETURNING id
      )
      SELECT (SELECT count(*) FROM claim)::int AS claimed, (SELECT count(*) FROM added)::int AS added
    `;
    return Number(rows[0]?.claimed ?? 0) > 0;
  },

  async restoreStarters(tenantId, buildingId, starters) {
    const sql = await db();
    const rows = await sql`
      WITH claim AS (
        INSERT INTO saved_simulation_starters (tenant_id, building_id) VALUES (${tenantId}, ${buildingId})
        ON CONFLICT DO NOTHING
      )
      INSERT INTO saved_simulations (id, tenant_id, building_id, name, description, starter_key, config, created_by, created_at, updated_at)
      SELECT x.id, ${tenantId}, ${buildingId}, x.name, x.description, x.starter_key, x.config, x.created_by,
             x.created_at::timestamptz, x.updated_at::timestamptz
      FROM jsonb_to_recordset(${starterRows(starters)}::jsonb)
           AS x(id text, name text, description text, starter_key text, config jsonb, created_by text, created_at text, updated_at text)
      ON CONFLICT DO NOTHING
      RETURNING starter_key
    `;
    return rows.map((r) => String(r.starter_key));
  },

  async addRun(run: StoredRun, keep) {
    const sql = await db();
    const { header } = run;
    // The simulation must be the tenant's own: nothing is inserted otherwise.
    const inserted = await sql`
      INSERT INTO saved_simulation_runs (id, simulation_id, tenant_id, building_id, started_at, ran_by, config, header, result)
      SELECT ${header.id}, s.id, s.tenant_id, s.building_id, ${header.startedAt}::timestamptz, ${header.ranBy},
             ${JSON.stringify(run.config)}::jsonb, ${JSON.stringify(header)}::jsonb, ${JSON.stringify(run.result)}::jsonb
      FROM saved_simulations s
      WHERE s.id = ${run.simulationId} AND s.tenant_id = ${run.tenantId}
      RETURNING id
    `;
    if (inserted.length === 0) throw new Error(`simulation ${run.simulationId} does not exist`);
    await sql`
      DELETE FROM saved_simulation_runs
      WHERE simulation_id = ${run.simulationId} AND tenant_id = ${run.tenantId}
        AND id NOT IN (
          SELECT id FROM saved_simulation_runs
          WHERE simulation_id = ${run.simulationId} AND tenant_id = ${run.tenantId}
          ORDER BY started_at DESC, id DESC
          LIMIT ${keep}
        )
    `;
  },

  async listRuns(tenantId, simulationId) {
    const sql = await db();
    const rows = await sql`
      SELECT header FROM saved_simulation_runs
      WHERE tenant_id = ${tenantId} AND simulation_id = ${simulationId}
      ORDER BY started_at DESC, id DESC
    `;
    return rows.map((r) => json<RunHeader>(r.header));
  },

  async getRun(tenantId, simulationId, runId) {
    const sql = await db();
    const rows = await sql`
      SELECT simulation_id, tenant_id, building_id, config, header, result FROM saved_simulation_runs
      WHERE tenant_id = ${tenantId} AND simulation_id = ${simulationId} AND id = ${runId}
    `;
    const r = rows[0];
    if (!r) return null;
    return {
      header: json<RunHeader>(r.header),
      simulationId: String(r.simulation_id),
      tenantId: String(r.tenant_id),
      buildingId: String(r.building_id),
      config: json<StoredRun['config']>(r.config),
      result: json<SimulationResult>(r.result),
    };
  },
};

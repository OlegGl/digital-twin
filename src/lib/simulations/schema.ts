/**
 * The tables of saved simulations. SERVER ONLY. Same rules as
 * `src/lib/platform/schema.ts`: additive, idempotent, cheap — this runs against
 * the production database on first use.
 *
 *  - `simulations`: one row per saved simulation; `config` holds its window and items.
 *  - `simulation_runs`: the stored runs (a snapshot of what ran, the header a
 *    list shows, the result). Deleted with their simulation.
 *  - `simulation_starters`: one row per tenant and building once the starter
 *    simulations have been added — so they are added once, and one that was
 *    deleted does not come back by itself.
 *
 * The partial unique index keeps a starter from being added twice when two
 * requests restore at the same moment.
 */
import { createSchemaEnsurer, ensurePlatformSchema } from '@/lib/platform/server';

export const SIMULATION_DDL: readonly string[] = [
  `CREATE TABLE IF NOT EXISTS simulations (
     id           TEXT PRIMARY KEY,
     tenant_id    TEXT NOT NULL REFERENCES tenants(id),
     building_id  TEXT NOT NULL,
     name         TEXT NOT NULL,
     description  TEXT NOT NULL DEFAULT '',
     starter_key  TEXT,
     config       JSONB NOT NULL,
     created_by   TEXT NOT NULL,
     created_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
     updated_at   TIMESTAMPTZ NOT NULL DEFAULT now()
   )`,
  `CREATE INDEX IF NOT EXISTS idx_simulations_building ON simulations (tenant_id, building_id, created_at)`,
  `CREATE UNIQUE INDEX IF NOT EXISTS idx_simulations_starter ON simulations (tenant_id, building_id, starter_key) WHERE starter_key IS NOT NULL`,
  `CREATE TABLE IF NOT EXISTS simulation_runs (
     id             TEXT PRIMARY KEY,
     simulation_id  TEXT NOT NULL REFERENCES simulations(id) ON DELETE CASCADE,
     tenant_id      TEXT NOT NULL,
     building_id    TEXT NOT NULL,
     started_at     TIMESTAMPTZ NOT NULL,
     ran_by         TEXT NOT NULL,
     config         JSONB NOT NULL,
     header         JSONB NOT NULL,
     result         JSONB NOT NULL
   )`,
  `CREATE INDEX IF NOT EXISTS idx_simulation_runs_simulation ON simulation_runs (simulation_id, started_at DESC)`,
  `CREATE TABLE IF NOT EXISTS simulation_starters (
     tenant_id    TEXT NOT NULL,
     building_id  TEXT NOT NULL,
     seeded_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
     PRIMARY KEY (tenant_id, building_id)
   )`,
];

export const ensureSimulationTables = createSchemaEnsurer('simulations', SIMULATION_DDL, ensurePlatformSchema);

/**
 * Team C's additions to the platform schema. SERVER ONLY. Same rules as
 * `src/lib/platform/schema.ts`: additive, idempotent, cheap — this runs against
 * the production database on first use.
 *
 *  - `incidents.detail`: what the incident feature keeps beside the platform
 *    columns (members as last seen, probable cause and its reason, runbook,
 *    resolution). NOT NULL with a constant default: a catalogue-only change.
 *  - `incident_events`: the incident's timeline (opened, alarm added, status
 *    changes, notes, work-order events).
 *  - `work_orders.follow_up`: the twin's "needs another look" mark on a mirrored
 *    work order (`WorkOrder.followUp`).
 */
import { createSchemaEnsurer, ensurePlatformSchema } from '@/lib/platform/server';

export const INCIDENT_DDL: readonly string[] = [
  `ALTER TABLE incidents ADD COLUMN IF NOT EXISTS detail JSONB NOT NULL DEFAULT '{}'`,
  `CREATE TABLE IF NOT EXISTS incident_events (
     id           TEXT PRIMARY KEY,
     incident_id  TEXT NOT NULL REFERENCES incidents(id) ON DELETE CASCADE,
     tenant_id    TEXT NOT NULL,
     at           TIMESTAMPTZ NOT NULL DEFAULT now(),
     type         TEXT NOT NULL,
     actor        TEXT NOT NULL,
     text         TEXT NOT NULL
   )`,
  `CREATE INDEX IF NOT EXISTS idx_incident_events_incident ON incident_events (incident_id, at)`,
  // "Needs another look" (the readings were still out of limits after the fix). Nullable, no default: a catalogue-only change.
  `ALTER TABLE work_orders ADD COLUMN IF NOT EXISTS follow_up JSONB`,
];

export const ensureIncidentTables = createSchemaEnsurer('incidents', INCIDENT_DDL, ensurePlatformSchema);

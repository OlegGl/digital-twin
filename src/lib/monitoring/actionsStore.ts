/**
 * Operator actions on alerts (acknowledge, note, resolve, reopen) in Postgres.
 * Each row carries a JSON snapshot of the alert as it was when the action was
 * taken, so a resolved alert stays listable after its episode has left the
 * 48 h evaluation window. Rows are scoped (see scope.ts): actions on a
 * simulated alert are only visible to the simulation run that raised it.
 */
import { randomUUID } from 'node:crypto';
import { sql } from '@/lib/db';
import type { StoredAction } from './assemble';
import type { Alert, AlertActionType } from './types';

// Created lazily, once per server instance (same pattern as `ensureSchema`).
let tableReady: Promise<void> | null = null;
export function ensureAlertActionsTable(): Promise<void> {
  if (!tableReady) {
    tableReady = (async () => {
      await sql`
        CREATE TABLE IF NOT EXISTS alert_actions (
          id          TEXT PRIMARY KEY,
          building_id TEXT NOT NULL,
          alert_id    TEXT NOT NULL,
          action      TEXT NOT NULL,
          actor       TEXT NOT NULL,
          note        TEXT,
          scope       TEXT NOT NULL DEFAULT '',
          snapshot    JSONB,
          created_at  TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp()
        )
      `;
      await sql`ALTER TABLE alert_actions ADD COLUMN IF NOT EXISTS scope TEXT NOT NULL DEFAULT ''`;
      await sql`CREATE INDEX IF NOT EXISTS idx_alert_actions_scope ON alert_actions (building_id, scope, created_at)`;
      await sql`CREATE INDEX IF NOT EXISTS idx_alert_actions_alert ON alert_actions (alert_id, created_at)`;
    })().catch((err) => {
      tableReady = null;
      throw err;
    });
  }
  return tableReady;
}

const iso = (v: unknown) => (v instanceof Date ? v.toISOString() : new Date(String(v)).toISOString());

function toAction(r: Record<string, unknown>): StoredAction {
  return {
    id: r.id as string,
    alertId: r.alert_id as string,
    action: r.action as AlertActionType,
    actor: r.actor as string,
    ...(r.note ? { note: r.note as string } : {}),
    createdAt: iso(r.created_at),
    scope: (r.scope as string) ?? '',
    simulated: !!r.scope,
  };
}

/**
 * The actions of a building that the requester may see — the given scopes
 * only — oldest first. (Snapshots are fetched separately: they are large.)
 */
export async function listAlertActions(buildingId: string, scopes: string[]): Promise<StoredAction[]> {
  await ensureAlertActionsTable();
  const rows = await sql`
    SELECT id, alert_id, action, actor, note, scope, created_at
    FROM (
      SELECT id, alert_id, action, actor, note, scope, created_at
      FROM alert_actions
      WHERE building_id = ${buildingId}
        AND scope IN (SELECT jsonb_array_elements_text(${JSON.stringify(scopes)}::jsonb))
      ORDER BY created_at DESC, id DESC
      LIMIT 5000
    ) recent
    ORDER BY created_at ASC, id ASC
  `;
  return rows.map(toAction);
}

/** The most recent stored snapshot of each of the given alerts, within the given scopes. */
export async function getAlertSnapshots(buildingId: string, alertIds: string[], scopes: string[]): Promise<Alert[]> {
  if (alertIds.length === 0) return [];
  await ensureAlertActionsTable();
  const rows = await sql`
    SELECT DISTINCT ON (alert_id) alert_id, snapshot
    FROM alert_actions
    WHERE building_id = ${buildingId}
      AND snapshot IS NOT NULL
      AND scope IN (SELECT jsonb_array_elements_text(${JSON.stringify(scopes)}::jsonb))
      AND alert_id IN (SELECT jsonb_array_elements_text(${JSON.stringify(alertIds)}::jsonb))
    ORDER BY alert_id, created_at DESC, id DESC
  `;
  return rows
    .map((r) => r.snapshot as Alert | null)
    .filter((s): s is Alert => !!s && typeof s === 'object' && typeof s.id === 'string');
}

export async function insertAlertAction(input: {
  buildingId: string;
  alertId: string;
  action: AlertActionType;
  actor: string;
  note?: string;
  /** '' (shared) or the scenario run id — see scope.ts. */
  scope: string;
  /** The alert as it is now (without its action history). */
  snapshot: Alert;
}): Promise<StoredAction> {
  await ensureAlertActionsTable();
  const snapshot: Alert = { ...input.snapshot, actions: [], workflow: 'new' };
  const rows = await sql`
    INSERT INTO alert_actions (id, building_id, alert_id, action, actor, note, scope, snapshot)
    VALUES (${randomUUID()}, ${input.buildingId}, ${input.alertId}, ${input.action}, ${input.actor},
            ${input.note ?? null}, ${input.scope}, ${JSON.stringify(snapshot)}::jsonb)
    RETURNING id, alert_id, action, actor, note, scope, created_at
  `;
  return toAction(rows[0]);
}

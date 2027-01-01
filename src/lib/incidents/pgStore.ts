/**
 * Postgres implementation of `HandoffStore`. SERVER ONLY.
 *
 * Every query binds the tenant. Tables are ensured lazily (`ensureIncidentTables`,
 * which first ensures the platform schema). The database client is loaded on
 * first use, so importing this module never needs a database.
 */
import type { WorkOrder, WorkOrderNote } from '@/lib/platform';
import type { IncidentChange } from './reconcile';
import { ensureIncidentTables } from './schema';
import type { HandoffStore, RemovedWorkOrder, Technician } from './store';
import type { IncidentDetailData, IncidentEvent, IncidentRecord } from './types';

type Row = Record<string, unknown>;

async function db() {
  if (!process.env.DATABASE_URL) throw new Error('DATABASE_URL is not set');
  const { sql } = await import('@/lib/db');
  await ensureIncidentTables();
  return sql;
}

const iso = (v: unknown): string => (v instanceof Date ? v.toISOString() : new Date(String(v)).toISOString());
const isoOrNull = (v: unknown): string | null => (v == null ? null : iso(v));
const json = <T>(v: unknown, fallback: T): T => {
  if (v == null) return fallback;
  if (typeof v === 'string') {
    try {
      return JSON.parse(v) as T;
    } catch {
      return fallback;
    }
  }
  return v as T;
};

const EMPTY_DETAIL: IncidentDetailData = {
  kind: 'reactive', primaryAlertId: null, primaryReason: '', members: [], systemTypes: [], structureIds: [], floorIds: [], runbook: [], resolution: null,
};

function incidentOf(r: Row): IncidentRecord {
  const detail = { ...EMPTY_DETAIL, ...json<Partial<IncidentDetailData>>(r.detail, {}) };
  return {
    id: String(r.id),
    tenantId: String(r.tenant_id),
    buildingId: String(r.building_id),
    scope: String(r.scope ?? ''),
    title: String(r.title),
    summary: (r.summary as string | null) ?? null,
    severity: r.severity as IncidentRecord['severity'],
    status: r.status as IncidentRecord['status'],
    alertIds: detail.members.map((m) => m.alertId),
    affectedSensorIds: json<string[]>(r.affected_sensor_ids, []),
    affectedEquipmentIds: json<string[]>(r.affected_equipment_ids, []),
    openedAt: iso(r.opened_at),
    updatedAt: iso(r.updated_at),
    closedAt: isoOrNull(r.closed_at),
    costEstimate: json<IncidentRecord['costEstimate']>(r.cost_estimate, null),
    workOrderId: (r.work_order_id as string | null) ?? null,
    detail,
  };
}

function orderOf(r: Row, notes: Row[]): WorkOrder {
  return {
    id: String(r.id),
    tenantId: String(r.tenant_id),
    buildingId: String(r.building_id),
    incidentId: (r.incident_id as string | null) ?? null,
    externalSystem: String(r.external_system),
    externalId: (r.external_id as string | null) ?? null,
    externalUrl: (r.external_url as string | null) ?? null,
    title: String(r.title),
    description: String(r.description ?? ''),
    priority: r.priority as WorkOrder['priority'],
    status: r.status as WorkOrder['status'],
    assignee: r.assignee_name
      ? { userId: (r.assignee_user_id as string | null) ?? null, name: String(r.assignee_name), externalId: (r.assignee_external_id as string | null) ?? null }
      : null,
    eta: isoOrNull(r.eta),
    notes: notes
      .filter((n) => n.work_order_id === r.id)
      .map(
        (n): WorkOrderNote => ({
          id: String(n.id),
          workOrderId: String(n.work_order_id),
          author: String(n.author),
          authorUserId: (n.author_user_id as string | null) ?? null,
          body: String(n.body),
          source: n.source === 'external' ? 'external' : 'twin',
          externalId: (n.external_id as string | null) ?? null,
          createdAt: iso(n.created_at),
        }),
      ),
    attachments: json<WorkOrder['attachments']>(r.attachments, []),
    labourHours: r.labour_hours == null ? null : Number(r.labour_hours),
    createdAt: iso(r.created_at),
    updatedAt: iso(r.updated_at),
    completedAt: isoOrNull(r.completed_at),
    syncedAt: isoOrNull(r.synced_at),
    followUp: json<WorkOrder['followUp']>(r.follow_up, null),
  };
}

const removedOf = (r: Row): RemovedWorkOrder => ({
  id: String(r.id), tenantId: String(r.tenant_id), externalSystem: String(r.external_system), externalId: (r.external_id as string | null) ?? null,
});

async function withNotes(sql: Awaited<ReturnType<typeof db>>, rows: Row[]): Promise<WorkOrder[]> {
  if (rows.length === 0) return [];
  const ids = rows.map((r) => String(r.id));
  const notes = (await sql`SELECT * FROM work_order_notes WHERE work_order_id = ANY(${ids}) ORDER BY created_at, id`) as Row[];
  return rows.map((r) => orderOf(r, notes));
}

export const pgHandoffStore: HandoffStore = {
  async listIncidents(tenantId, buildingId, scopes) {
    const sql = await db();
    const rows = (await sql`
      SELECT * FROM incidents
      WHERE tenant_id = ${tenantId} AND building_id = ${buildingId} AND scope = ANY(${scopes})
        AND (status NOT IN ('resolved', 'closed') OR updated_at > now() - interval '30 days')
      ORDER BY opened_at DESC
      LIMIT 300
    `) as Row[];
    return rows.map(incidentOf);
  },

  async getIncident(tenantId, id) {
    const sql = await db();
    const rows = (await sql`SELECT * FROM incidents WHERE tenant_id = ${tenantId} AND id = ${id}`) as Row[];
    return rows[0] ? incidentOf(rows[0]) : null;
  },

  async saveIncident({ record: r, basedOn }: IncidentChange) {
    const sql = await db();
    const sensors = JSON.stringify(r.affectedSensorIds);
    const equipment = JSON.stringify(r.affectedEquipmentIds);
    const detail = JSON.stringify(r.detail);
    let written: Row[];
    if (basedOn === null) {
      written = (await sql`
        INSERT INTO incidents (id, tenant_id, building_id, scope, title, summary, severity, status,
                               affected_sensor_ids, affected_equipment_ids, work_order_id, opened_at, updated_at, closed_at, detail)
        VALUES (${r.id}, ${r.tenantId}, ${r.buildingId}, ${r.scope}, ${r.title}, ${r.summary ?? null}, ${r.severity}, ${r.status},
                ${sensors}::jsonb, ${equipment}::jsonb, ${r.workOrderId ?? null}, ${r.openedAt}::timestamptz, ${r.updatedAt}::timestamptz,
                ${r.closedAt ?? null}::timestamptz, ${detail}::jsonb)
        ON CONFLICT (id) DO NOTHING
        RETURNING id
      `) as Row[];
    } else {
      // `cost_estimate` is another feature's column and is deliberately not written here.
      // Compared at millisecond precision: that is what the application holds.
      written = (await sql`
        UPDATE incidents SET
          title = ${r.title}, summary = ${r.summary ?? null}, severity = ${r.severity}, status = ${r.status},
          affected_sensor_ids = ${sensors}::jsonb, affected_equipment_ids = ${equipment}::jsonb,
          work_order_id = ${r.workOrderId ?? null}, updated_at = ${r.updatedAt}::timestamptz,
          closed_at = ${r.closedAt ?? null}::timestamptz, detail = ${detail}::jsonb
        WHERE id = ${r.id} AND tenant_id = ${r.tenantId}
          AND date_trunc('milliseconds', updated_at) = date_trunc('milliseconds', ${basedOn}::timestamptz)
        RETURNING id
      `) as Row[];
    }
    if (written.length === 0) return false;
    const members = r.detail.members;
    if (members.length > 0) {
      // Each row carries the alert's own scope, as the alert registry has it.
      await sql`
        INSERT INTO incident_alerts (incident_id, building_id, scope, alert_id)
        SELECT ${r.id}, ${r.buildingId}, * FROM unnest(${members.map((m) => m.scope ?? r.scope)}::text[], ${members.map((m) => m.alertId)}::text[])
        ON CONFLICT DO NOTHING
      `;
    }
    return true;
  },

  async setIncidentCost(tenantId, id, cost, at) {
    const sql = await db();
    await sql`
      UPDATE incidents
      SET cost_estimate = ${JSON.stringify(cost)}::jsonb, detail = jsonb_set(detail, '{costAt}', to_jsonb(${at}::text))
      WHERE id = ${id} AND tenant_id = ${tenantId}
    `;
  },

  async addEvents(events: IncidentEvent[]) {
    if (events.length === 0) return;
    const sql = await db();
    await sql`
      INSERT INTO incident_events (id, incident_id, tenant_id, at, type, actor, text)
      SELECT * FROM unnest(
        ${events.map((e) => e.id)}::text[], ${events.map((e) => e.incidentId)}::text[], ${events.map((e) => e.tenantId)}::text[],
        ${events.map((e) => e.at)}::timestamptz[], ${events.map((e) => e.type)}::text[], ${events.map((e) => e.actor)}::text[],
        ${events.map((e) => e.text)}::text[])
      ON CONFLICT (id) DO NOTHING
    `;
  },

  async listEvents(tenantId, incidentId) {
    const sql = await db();
    const rows = (await sql`
      SELECT * FROM incident_events WHERE tenant_id = ${tenantId} AND incident_id = ${incidentId} ORDER BY at, id LIMIT 500
    `) as Row[];
    return rows.map((r) => ({
      id: String(r.id), incidentId: String(r.incident_id), tenantId: String(r.tenant_id), at: iso(r.at),
      type: r.type as IncidentEvent['type'], actor: String(r.actor), text: String(r.text),
    }));
  },

  async insertWorkOrder(o: WorkOrder) {
    const sql = await db();
    await sql`
      INSERT INTO work_orders (id, tenant_id, building_id, incident_id, external_system, external_id, external_url, title, description,
                               priority, status, assignee_user_id, assignee_name, assignee_external_id, eta, labour_hours, attachments,
                               created_at, updated_at, completed_at, synced_at)
      VALUES (${o.id}, ${o.tenantId}, ${o.buildingId}, ${o.incidentId ?? null}, ${o.externalSystem}, ${o.externalId}, ${o.externalUrl ?? null},
              ${o.title}, ${o.description}, ${o.priority}, ${o.status}, ${o.assignee?.userId ?? null}, ${o.assignee?.name ?? null},
              ${o.assignee?.externalId ?? null}, ${o.eta}::timestamptz, ${o.labourHours}, ${JSON.stringify(o.attachments)}::jsonb,
              ${o.createdAt}::timestamptz, ${o.updatedAt}::timestamptz, ${o.completedAt ?? null}::timestamptz, ${o.syncedAt ?? null}::timestamptz)
    `;
    await pgHandoffStore.saveWorkOrder(o);
  },

  async saveWorkOrder(o: WorkOrder) {
    const sql = await db();
    await sql`
      UPDATE work_orders SET
        external_id = ${o.externalId}, external_url = ${o.externalUrl ?? null}, title = ${o.title}, description = ${o.description},
        priority = ${o.priority}, status = ${o.status}, assignee_user_id = ${o.assignee?.userId ?? null},
        assignee_name = ${o.assignee?.name ?? null}, assignee_external_id = ${o.assignee?.externalId ?? null},
        eta = ${o.eta}::timestamptz, labour_hours = ${o.labourHours}, attachments = ${JSON.stringify(o.attachments)}::jsonb,
        updated_at = ${o.updatedAt}::timestamptz, completed_at = ${o.completedAt ?? null}::timestamptz, synced_at = ${o.syncedAt ?? null}::timestamptz,
        follow_up = ${o.followUp ? JSON.stringify(o.followUp) : null}::jsonb
      WHERE id = ${o.id} AND tenant_id = ${o.tenantId}
    `;
    if (o.notes.length === 0) return;
    const n = o.notes;
    await sql`
      INSERT INTO work_order_notes (id, work_order_id, tenant_id, author, author_user_id, body, source, external_id, created_at)
      SELECT * FROM unnest(
        ${n.map((x) => x.id)}::text[], ${n.map(() => o.id)}::text[], ${n.map(() => o.tenantId)}::text[], ${n.map((x) => x.author)}::text[],
        ${n.map((x) => x.authorUserId ?? null)}::text[], ${n.map((x) => x.body)}::text[], ${n.map((x) => x.source)}::text[],
        ${n.map((x) => x.externalId ?? null)}::text[], ${n.map((x) => x.createdAt)}::timestamptz[])
      ON CONFLICT DO NOTHING
    `;
  },

  async getWorkOrder(tenantId, id) {
    const sql = await db();
    const rows = (await sql`SELECT * FROM work_orders WHERE tenant_id = ${tenantId} AND id = ${id}`) as Row[];
    return (await withNotes(sql, rows))[0] ?? null;
  },

  async getWorkOrders(tenantId, ids) {
    if (ids.length === 0) return [];
    const sql = await db();
    const rows = (await sql`SELECT * FROM work_orders WHERE tenant_id = ${tenantId} AND id = ANY(${ids})`) as Row[];
    return withNotes(sql, rows);
  },

  async findWorkOrderByExternal(system, externalId) {
    const sql = await db();
    const rows = (await sql`SELECT * FROM work_orders WHERE external_system = ${system} AND external_id = ${externalId} LIMIT 1`) as Row[];
    return (await withNotes(sql, rows))[0] ?? null;
  },

  async listWorkOrders(tenantId, filter = {}) {
    const sql = await db();
    const assignee = filter.assigneeUserId ?? null;
    const rows = (await sql`
      SELECT * FROM work_orders
      WHERE tenant_id = ${tenantId} AND (${assignee}::text IS NULL OR assignee_user_id = ${assignee})
      ORDER BY created_at DESC
      LIMIT 200
    `) as Row[];
    return withNotes(sql, rows);
  },

  async listTechnicians(tenantId): Promise<Technician[]> {
    const sql = await db();
    const rows = (await sql`
      SELECT id, name, email FROM users WHERE tenant_id = ${tenantId} AND role = 'technician' AND status = 'active' ORDER BY name, id
    `) as Row[];
    return rows.map((r) => ({ id: String(r.id), name: String(r.name), email: String(r.email) }));
  },

  async relinkIncidentWorkOrder(tenantId, incidentId, fromOrderId, toOrderId, at) {
    const sql = await db();
    await sql`
      UPDATE incidents SET work_order_id = ${toOrderId}, updated_at = ${at}::timestamptz
      WHERE tenant_id = ${tenantId} AND id = ${incidentId} AND work_order_id = ${fromOrderId}
    `;
  },

  // Every statement below repeats `scope <> ''` (a simulated incident) and the
  // test-system list itself, so that no caller can make it reach real data.
  async deleteSimulatedIncidents(filter, testSystems) {
    const sql = await db();
    const systems = [...testSystems];
    const tenantId = filter.tenantId;
    const scopes = 'scopes' in filter ? filter.scopes.filter((x) => x !== '') : null;
    const before = 'updatedBefore' in filter ? filter.updatedBefore : null;
    if (scopes && scopes.length === 0) return { incidentIds: [], workOrders: [] };
    const found = (await sql`
      SELECT i.id FROM incidents i
      WHERE i.tenant_id = ${tenantId} AND i.scope <> ''
        AND (${scopes}::text[] IS NULL OR i.scope = ANY(${scopes}::text[]))
        AND (${before}::timestamptz IS NULL OR (
              i.updated_at < ${before}::timestamptz
              AND NOT EXISTS (SELECT 1 FROM work_orders w WHERE w.tenant_id = i.tenant_id AND w.incident_id = i.id AND w.updated_at >= ${before}::timestamptz)))
        AND NOT EXISTS (SELECT 1 FROM work_orders w WHERE w.tenant_id = i.tenant_id AND w.incident_id = i.id AND w.external_system <> ALL(${systems}::text[]))
      LIMIT 500
    `) as Row[];
    const ids = found.map((r) => String(r.id));
    if (ids.length === 0) return { incidentIds: [], workOrders: [] };
    const [orders, incidents] = await sql.transaction([
      sql`
        DELETE FROM work_orders
        WHERE tenant_id = ${tenantId} AND incident_id = ANY(${ids}) AND external_system = ANY(${systems}::text[])
          AND incident_id IN (SELECT id FROM incidents WHERE tenant_id = ${tenantId} AND scope <> '')
        RETURNING id, tenant_id, external_system, external_id
      `,
      sql`DELETE FROM incidents WHERE tenant_id = ${tenantId} AND id = ANY(${ids}) AND scope <> '' RETURNING id`,
    ]);
    return { incidentIds: (incidents as Row[]).map((r) => String(r.id)), workOrders: (orders as Row[]).map(removedOf) };
  },

  async deleteFinishedTestWorkOrders(tenantId, testSystems) {
    const sql = await db();
    const systems = [...testSystems];
    const rows = (await sql`
      DELETE FROM work_orders
      WHERE tenant_id = ${tenantId} AND external_system = ANY(${systems}::text[]) AND status IN ('completed', 'cancelled')
        AND incident_id IN (SELECT id FROM incidents WHERE tenant_id = ${tenantId} AND scope <> '')
      RETURNING id, tenant_id, external_system, external_id
    `) as Row[];
    const ids = rows.map((r) => String(r.id));
    if (ids.length > 0) {
      await sql`UPDATE incidents SET work_order_id = NULL WHERE tenant_id = ${tenantId} AND scope <> '' AND work_order_id = ANY(${ids})`;
    }
    return rows.map(removedOf);
  },
};

/**
 * The demo tenant needs somebody to send a work order to. Until the sign-in
 * feature seeds its personas, this adds the demo technician — with the id that
 * feature uses, no password (it cannot sign in), and only when the tenant has
 * no technician at all. Idempotent; a row that already exists is left alone.
 */
export async function ensureDemoTechnician(tenantId: string): Promise<void> {
  const { DEMO_TENANT_ID } = await import('@/lib/platform');
  if (tenantId !== DEMO_TENANT_ID) return;
  const sql = await db();
  await sql`
    INSERT INTO users (id, tenant_id, email, name, role)
    SELECT 'user-demo-technician', ${tenantId}, 'demo-technician@example.invalid', 'Demo technician', 'technician'
    WHERE NOT EXISTS (SELECT 1 FROM users WHERE tenant_id = ${tenantId} AND role = 'technician')
    ON CONFLICT DO NOTHING
  `;
}

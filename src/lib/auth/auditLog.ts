/** Reading the audit trail (the writer is `recordAudit` in the platform layer). SERVER ONLY. */
import { ensurePlatformSchema } from '@/lib/platform/db';
import type { AuditEvent, Role, TenantScope } from '@/lib/platform';

export interface AuditQuery {
  /** Events whose action starts with this ("user.", "session.login"). */
  action?: string;
  /** Matches the actor's name, the target id or the action (case-insensitive substring). */
  search?: string;
  buildingId?: string;
  /** ISO times. */
  from?: string;
  to?: string;
  /** Page size, 1–200 (default 50). */
  limit?: number;
  /** Return events strictly older than this ISO time (the previous page's last `at`). */
  before?: string;
}

export interface AuditPage {
  events: AuditEvent[];
  /** Pass as `before` for the next page; null on the last page. */
  nextBefore: string | null;
}

const iso = (v: unknown) => (v instanceof Date ? v.toISOString() : new Date(String(v)).toISOString());
const validTime = (v: string | undefined) => (v && Number.isFinite(Date.parse(v)) ? new Date(v).toISOString() : null);
const like = (v: string) => v.replace(/[\\%_]/g, (c) => `\\${c}`);

/** The audit events of ONE tenant, newest first. */
export async function listAuditEvents(scope: Pick<TenantScope, 'tenantId'>, query: AuditQuery = {}): Promise<AuditPage> {
  if (!process.env.DATABASE_URL) throw new Error('DATABASE_URL is not set');
  const { sql } = await import('@/lib/db');
  await ensurePlatformSchema();
  const limit = Math.min(200, Math.max(1, Math.floor(query.limit ?? 50)));
  const action = query.action?.trim() ? `${like(query.action.trim())}%` : null;
  const search = query.search?.trim() ? `%${like(query.search.trim().slice(0, 100))}%` : null;
  const rows = await sql.query(
    `SELECT id, tenant_id, at, actor_user_id, actor_label, actor_role, action, target_type, target_id, building_id, detail, ip
       FROM audit_events
      WHERE tenant_id = $1
        AND ($2::text IS NULL OR action LIKE $2)
        AND ($3::text IS NULL OR actor_label ILIKE $3 OR target_id ILIKE $3 OR action ILIKE $3 OR detail::text ILIKE $3)
        AND ($4::text IS NULL OR building_id = $4)
        AND ($5::timestamptz IS NULL OR at >= $5::timestamptz)
        AND ($6::timestamptz IS NULL OR at <= $6::timestamptz)
        AND ($7::timestamptz IS NULL OR at < $7::timestamptz)
      ORDER BY at DESC, id DESC
      LIMIT $8`,
    [scope.tenantId, action, search, query.buildingId?.trim() || null, validTime(query.from), validTime(query.to), validTime(query.before), limit + 1],
  );
  const events: AuditEvent[] = rows.slice(0, limit).map((r) => ({
    id: r.id as string,
    tenantId: r.tenant_id as string,
    at: iso(r.at),
    actorUserId: (r.actor_user_id as string | null) ?? null,
    actorLabel: r.actor_label as string,
    actorRole: (r.actor_role as Role | null) ?? null,
    action: r.action as string,
    targetType: r.target_type as string,
    targetId: (r.target_id as string | null) ?? null,
    buildingId: (r.building_id as string | null) ?? null,
    detail: (r.detail as Record<string, unknown>) ?? {},
    ip: (r.ip as string | null) ?? null,
  }));
  return { events, nextBefore: rows.length > limit && events.length > 0 ? events[events.length - 1].at : null };
}

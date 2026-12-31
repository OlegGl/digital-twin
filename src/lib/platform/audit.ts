/**
 * Audit trail: who did what to what, when. Pure contract plus a recorder that
 * never throws — a failed audit write must not fail the action it describes
 * (it is logged instead). The Postgres writer is in `./db.ts`.
 */
import { z } from 'zod';
import { RoleSchema } from './roles';
import type { Session } from './session';

export const AuditEventSchema = z.object({
  id: z.string().min(1),
  tenantId: z.string().min(1),
  /** When it happened (ISO). */
  at: z.string().datetime({ offset: true }),
  /** Who: a user, or null for the system itself (a connector, a scheduled job). */
  actorUserId: z.string().nullable(),
  /** The actor's name as it was at the time — kept even if the user is later removed. */
  actorLabel: z.string().min(1),
  actorRole: RoleSchema.nullable(),
  /** What, as `<area>.<verb>`: "alert.acknowledge", "user.create", "workorder.dispatch", "session.login". */
  action: z.string().regex(/^[a-z0-9_]+(\.[a-z0-9_]+)+$/),
  /** The kind of thing acted on: "alert", "incident", "work_order", "user", "integration", "tariff", … */
  targetType: z.string().min(1),
  targetId: z.string().nullable(),
  buildingId: z.string().nullable(),
  /** Small, non-secret context (before/after values, a note). Never credentials. */
  detail: z.record(z.string(), z.unknown()),
  ip: z.string().nullable(),
});
export type AuditEvent = z.infer<typeof AuditEventSchema>;

export interface NewAuditEvent {
  /** The acting session; omit (with `tenantId`) for something the system did. */
  session?: Pick<Session, 'tenantId' | 'user'> | null;
  /** Required when there is no session. */
  tenantId?: string;
  /** Overrides the actor's name; defaults to the session user's name, or "system". */
  actorLabel?: string;
  action: string;
  target: { type: string; id?: string | null };
  buildingId?: string | null;
  detail?: Record<string, unknown>;
  ip?: string | null;
  /** Defaults to now. */
  at?: string | Date;
}

/** Where audit events go. */
export interface AuditSink {
  write(event: AuditEvent): Promise<void>;
}

/** Builds the stored event from what a caller passes. Throws on an invalid event. */
export function buildAuditEvent(input: NewAuditEvent, now: number = Date.now(), id: string = globalThis.crypto.randomUUID()): AuditEvent {
  const tenantId = input.session?.tenantId ?? input.tenantId;
  if (!tenantId) throw new Error('recordAudit: a session or a tenantId is required');
  const at = input.at instanceof Date ? input.at.toISOString() : (input.at ?? new Date(now).toISOString());
  return AuditEventSchema.parse({
    id,
    tenantId,
    at,
    actorUserId: input.session?.user.id ?? null,
    actorLabel: input.actorLabel ?? input.session?.user.name ?? 'system',
    actorRole: input.session?.user.role ?? null,
    action: input.action,
    targetType: input.target.type,
    targetId: input.target.id ?? null,
    buildingId: input.buildingId ?? null,
    detail: input.detail ?? {},
    ip: input.ip ?? null,
  });
}

export type AuditRecorder = (input: NewAuditEvent) => Promise<AuditEvent | null>;

/**
 * A recorder over a sink. It resolves to the stored event, or to null when the
 * event could not be stored (invalid, or the sink failed) — in which case a
 * warning is logged. It never rejects.
 */
export function createAuditRecorder(
  sink: AuditSink,
  warn: (message: string, err?: unknown) => void = (m, e) => console.warn(m, e ?? ''),
): AuditRecorder {
  return async (input) => {
    let event: AuditEvent;
    try {
      event = buildAuditEvent(input);
    } catch (err) {
      warn(`[audit] dropped invalid event "${input?.action}"`, err);
      return null;
    }
    try {
      await sink.write(event);
      return event;
    } catch (err) {
      warn(`[audit] not recorded (audit store unavailable): ${event.action} ${event.targetType}${event.targetId ? ` ${event.targetId}` : ''}`, err);
      return null;
    }
  };
}

/**
 * Work orders: the twin's mirror of what lives in the maintenance system, and
 * the four ways it changes — dispatch (twin → system), a technician working
 * from the twin's own screens (twin → system → mirror), a webhook (system →
 * mirror) and sync-on-read (the twin polls when its copy is old).
 *
 * Everything is request-driven: no timers, no queues. Dependencies are
 * injected, so the same code runs on Postgres and in the tests.
 */
import { z } from 'zod';
import {
  PermissionDeniedError,
  PlatformError,
  can,
  canReachWorkOrder,
  canReopenWorkOrder,
  canTransitionWorkOrder,
  isWorkOrderFinal,
  requirePermission,
  WorkOrderPrioritySchema,
  type AuditRecorder,
  type MaintenanceConnector,
  type Session,
  type WorkOrder,
  type WorkOrderChange,
  type WorkOrderFollowUp,
  type WorkOrderStatus,
  type WorkOrderUpdate,
} from '@/lib/platform';
import { stableId } from '@/lib/incidents/grouping';
import type { HandoffStore, RemovedWorkOrder, Technician } from '@/lib/incidents/store';
import type { IncidentEvent } from '@/lib/incidents/types';

/** A mirrored work order older than this is refreshed from the maintenance system when it is read. */
export const SYNC_AFTER_MS = 30_000;

/** What a technician can do from the twin's "My work" screens. */
export const TechActionSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('accept') }),
  z.object({ type: z.literal('start') }),
  z.object({ type: z.literal('hold') }),
  z.object({ type: z.literal('complete') }),
  /** Takes a completed job back after the twin flagged it "needs another look" (readings still out of limits). */
  z.object({ type: z.literal('reopen') }),
  z.object({ type: z.literal('eta'), eta: z.string().datetime({ offset: true }).nullable() }),
  z.object({ type: z.literal('note'), body: z.string().trim().min(1).max(2000) }),
  z.object({ type: z.literal('hours'), hours: z.number().positive().max(24) }),
  z.object({ type: z.literal('parts'), parts: z.string().trim().min(1).max(500) }),
  z.object({
    type: z.literal('photo'),
    name: z.string().trim().min(1).max(200),
    contentType: z.string().min(1).max(100),
    sizeBytes: z.number().int().nonnegative().max(1_000_000_000).nullable().optional(),
  }),
]);
export type TechAction = z.infer<typeof TechActionSchema>;

export const DispatchInputSchema = z.object({
  title: z.string().trim().min(1).max(200),
  description: z.string().max(6000).default(''),
  priority: WorkOrderPrioritySchema,
  assigneeUserId: z.string().min(1).max(100),
});
export type DispatchInput = z.infer<typeof DispatchInputSchema>;

export interface NewOrderContext {
  buildingId: string;
  incidentId: string | null;
  location: string | null;
  affectedEquipmentIds: string[];
  twinUrl: string | null;
}

export class NotFoundError extends PlatformError {
  constructor(what = 'Work order') {
    super(`${what} not found`, 404, 'not-found');
  }
}
export class ConflictError extends PlatformError {
  constructor(message: string) {
    super(message, 409, 'conflict');
  }
}
export class BadRequestError extends PlatformError {
  constructor(message: string) {
    super(message, 400, 'bad-request');
  }
}

const STATUS_EVENT: Record<WorkOrderStatus, string> = {
  requested: 'Work order sent back to the queue',
  assigned: 'Work order accepted',
  in_progress: 'Work started',
  on_hold: 'Work put on hold',
  completed: 'Work completed',
  cancelled: 'Work order cancelled',
};

export const RESUMED_EVENT = 'Work resumed';
export const REOPENED_EVENT = 'Work order reopened — the readings were still out of limits after the fix';
export const STATUS_WORDS: Record<WorkOrderStatus, string> = {
  requested: 'requested', assigned: 'accepted', in_progress: 'in progress', on_hold: 'on hold', completed: 'completed', cancelled: 'cancelled',
};

export interface AppliedUpdate {
  order: WorkOrder;
  changed: boolean;
  events: string[];
  /** The status change that was applied, if any. */
  status?: { from: WorkOrderStatus; to: WorkOrderStatus; reopened: boolean };
  /** A reported status that does not follow from the mirror's (see `applyUpdate`) — not applied. */
  rejected?: { from: WorkOrderStatus; to: WorkOrderStatus };
  /** True when the report is older than what the mirror already holds: only its notes were merged. */
  stale?: boolean;
}

/**
 * Merges what the maintenance system reports into the mirror. Absent fields
 * are unchanged; notes are matched by their id there, so a repeated delivery
 * changes nothing. Returns what changed, in words, for the incident timeline
 * (`{time:<ISO>}` is rendered in the reader's time zone).
 *
 * A report is not taken at its word:
 *  - one OLDER than the mirror (`updatedAt` before the mirror's — a webhook
 *    delivered late, or a poll that read the system before a change the mirror
 *    already has) only contributes its notes. It can never put a job back into
 *    an earlier state. `initial` (the answer to creating the job) is exempt;
 *  - a status is applied only when it follows from the mirror's status by the
 *    transition rules — in one step or several, because a polled system may
 *    have moved on twice between two reads — or when it is the reopening of a
 *    completed job. Anything else (a finished job going back to the queue, a
 *    cancelled one coming back) is reported as `rejected` and left alone.
 */
export function applyUpdate(order: WorkOrder, update: WorkOrderUpdate, syncedAt: string, options: { initial?: boolean } = {}): AppliedUpdate {
  const next: WorkOrder = structuredClone(order);
  const events: string[] = [];
  const stale = !options.initial && update.updatedAt < order.updatedAt;
  let status: AppliedUpdate['status'];
  let rejected: AppliedUpdate['rejected'];
  if (stale) {
    // Keep the notes (matched by id, so merging is always safe); ignore the rest.
    update = { externalId: update.externalId, updatedAt: update.updatedAt, ...(update.notes ? { notes: update.notes } : {}) };
  }
  if (update.externalUrl !== undefined && update.externalUrl !== next.externalUrl) next.externalUrl = update.externalUrl;
  if (update.status && update.status !== next.status) {
    const from = next.status;
    const to = update.status;
    if (options.initial || canReachWorkOrder(from, to)) {
      next.status = to;
      if (to === 'completed') next.completedAt = update.updatedAt;
      // Back to work after a hold reads "resumed", not a second "started".
      events.push(from === 'on_hold' && to === 'in_progress' ? RESUMED_EVENT : STATUS_EVENT[to]);
      status = { from, to, reopened: false };
    } else if (canTransitionWorkOrder(from, to, 'reopen')) {
      next.status = to;
      next.completedAt = null;
      events.push(REOPENED_EVENT);
      status = { from, to, reopened: true };
    } else {
      rejected = { from, to };
    }
  }
  if (update.assignee !== undefined) {
    const a = update.assignee;
    const before = next.assignee;
    if (!a) {
      if (before) events.push('Technician unassigned');
      next.assignee = null;
    } else {
      // Keep our own user id when the system only knows the person by its own id or name.
      const userId = a.userId ?? (before && (before.externalId === a.externalId || before.name === a.name) ? before.userId ?? null : null);
      const merged = { userId, name: a.name, externalId: a.externalId ?? null };
      if (!before || before.name !== merged.name || (before.userId ?? null) !== merged.userId) events.push(`Assigned to ${merged.name}`);
      next.assignee = merged;
    }
  }
  if (update.eta !== undefined && update.eta !== next.eta) {
    next.eta = update.eta;
    events.push(update.eta ? `Expected fix time set: {time:${update.eta}}` : 'Expected fix time removed');
  }
  if (update.labourHours !== undefined && update.labourHours !== next.labourHours) {
    next.labourHours = update.labourHours;
    if (update.labourHours != null) events.push(`Labour logged: ${update.labourHours} h in total`);
  }
  let notesAdded = false;
  for (const n of update.notes ?? []) {
    if (next.notes.some((x) => x.externalId === n.externalId)) continue;
    next.notes.push({
      id: stableId('won', `${next.id}|${n.externalId}`),
      workOrderId: next.id,
      author: n.author,
      authorUserId: null,
      body: n.body,
      source: 'external',
      externalId: n.externalId,
      createdAt: n.createdAt,
    });
    notesAdded = true;
  }
  // Stable: notes written in the same instant keep the order the maintenance system gave them.
  next.notes.sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  if (update.attachments) {
    const known = new Set(next.attachments.map((a) => a.id));
    for (const a of update.attachments) {
      if (!known.has(a.id)) events.push(`Photo attached: ${a.name} (details only — the file stays in the maintenance system)`);
    }
    if (JSON.stringify(update.attachments) !== JSON.stringify(next.attachments)) next.attachments = update.attachments;
  }
  const changed = notesAdded || JSON.stringify({ ...next, notes: 0 }) !== JSON.stringify({ ...order, notes: 0 });
  if (changed && update.updatedAt > next.updatedAt) next.updatedAt = update.updatedAt;
  next.syncedAt = syncedAt;
  return { order: next, changed, events, ...(status ? { status } : {}), ...(rejected ? { rejected } : {}), ...(stale ? { stale } : {}) };
}

/** Who is named when the twin itself acts on a rule. */
export const RULE_ACTOR = 'Twin (readings check)';

export interface WorkOrderServiceDeps {
  store: HandoffStore;
  /** Systems whose work orders are test data (the built-in stand-in). Only these can ever be cleared. */
  testSystems?: readonly string[];
  /** Deletes orders in a test system (the stand-in's own rows); returns how many. */
  removeExternalTestOrders?: (system: string, tenantId: string, externalIds: string[]) => Promise<number>;
  /** The enabled connector for a system, or null. */
  connector(system: string): MaintenanceConnector | null;
  defaultSystem: string;
  audit: AuditRecorder;
  now?: () => number;
  syncAfterMs?: number;
  /** Runs before the tenant's technicians are listed (seeds the demo technician). */
  prepareTechnicians?: (tenantId: string) => Promise<void>;
  log?: (message: string, err?: unknown) => void;
}

export function createWorkOrderService(deps: WorkOrderServiceDeps) {
  const now = deps.now ?? Date.now;
  const syncAfter = deps.syncAfterMs ?? SYNC_AFTER_MS;
  const log = deps.log ?? ((m, e) => console.warn(m, e ?? ''));
  const stamp = () => new Date(now()).toISOString();

  /** Technicians act only on work orders assigned to them; roles that dispatch act on any. */
  const ownOnly = (session: Session) => !can(session.user.role, 'workorders.dispatch');

  async function timeline(order: WorkOrder, texts: string[], actor: string, at: string, key: string) {
    if (!order.incidentId || texts.length === 0) return;
    const events: IncidentEvent[] = texts.map((text) => ({
      id: stableId('evt', `${order.incidentId}|workorder|${order.id}|${key}|${text}`),
      incidentId: order.incidentId!,
      tenantId: order.tenantId,
      at,
      type: 'workorder',
      actor,
      text,
    }));
    try {
      await deps.store.addEvents(events);
    } catch (err) {
      log('work orders: could not add to the incident timeline', err);
    }
  }

  /**
   * Stores what the maintenance system reported. `touch`: also record that the
   * mirror was checked just now, even when nothing changed. `via` says how the
   * report arrived; `actor` who is named on the incident timeline.
   *
   * The report is merged into the mirror AS IT IS NOW, not as the caller read
   * it a moment ago: between that read and this write another request (a
   * webhook, a technician's button) may have stored something newer, and a
   * write based on the older copy would put the job back.
   */
  async function absorb(
    given: WorkOrder,
    update: WorkOrderUpdate,
    actor: string,
    via: 'action' | 'webhook' | 'poll',
    touch = true,
  ): Promise<AppliedUpdate> {
    const order = (await deps.store.getWorkOrder(given.tenantId, given.id).catch(() => null)) ?? given;
    const result = applyUpdate(order, update, stamp());
    if (result.changed || touch) await deps.store.saveWorkOrder(result.order);
    await timeline(result.order, result.events, actor, update.updatedAt, update.updatedAt);
    if (result.rejected) {
      log(`work orders: ${via} reported ${order.id} as ${result.rejected.to} while it is ${result.rejected.from} here — not applied`);
      await deps.audit({
        tenantId: order.tenantId,
        actorLabel: actor,
        action: 'workorder.sync_rejected',
        target: { type: 'work_order', id: order.id },
        buildingId: order.buildingId,
        detail: { via, system: order.externalSystem, from: result.rejected.from, to: result.rejected.to, reason: 'not a valid status change' },
      });
    }
    return result;
  }

  async function syncIfStale(order: WorkOrder): Promise<WorkOrder> {
    if (isWorkOrderFinal(order.status) || !order.externalId) return order;
    if (order.syncedAt && now() - Date.parse(order.syncedAt) < syncAfter) return order;
    const connector = deps.connector(order.externalSystem);
    if (!connector) return order;
    try {
      const update = await connector.getWorkOrder(order.externalId);
      if (!update) return order;
      const result = await absorb(order, update, update.changedBy ?? connector.label, 'poll');
      if (result.status) {
        // A status the twin learned by asking is recorded like one it was told (the webhook).
        await deps.audit({
          tenantId: order.tenantId,
          actorLabel: connector.label,
          action: 'workorder.sync',
          target: { type: 'work_order', id: order.id },
          buildingId: order.buildingId,
          detail: { via: 'poll', system: connector.system, from: result.status.from, to: result.status.to, ...(update.changedBy ? { changedBy: update.changedBy } : {}) },
        });
      }
      return result.order;
    } catch (err) {
      // The mirror is shown as it is, with its age.
      log('work orders: sync failed, showing the stored copy', err);
      return order;
    }
  }

  async function removeFromTestSystems(removed: RemovedWorkOrder[]): Promise<number> {
    let n = 0;
    const systems = new Set(deps.testSystems ?? []);
    const byOwner = new Map<string, RemovedWorkOrder[]>();
    for (const r of removed) {
      if (!r.externalId || !systems.has(r.externalSystem)) continue;
      const key = `${r.externalSystem}|${r.tenantId}`;
      byOwner.set(key, [...(byOwner.get(key) ?? []), r]);
    }
    for (const group of byOwner.values()) {
      try {
        n += (await deps.removeExternalTestOrders?.(group[0].externalSystem, group[0].tenantId, group.map((r) => r.externalId!))) ?? 0;
      } catch (err) {
        log('work orders: could not remove test jobs from the stand-in maintenance system', err);
      }
    }
    return n;
  }

  /**
   * The twin's own finding about a completed job: the verification period has
   * passed and a reading is still out of limits. It does NOT change the job's
   * status — the job stays completed until its technician takes it back
   * (`reopen`) — it marks the mirror so the technician sees it at the top of
   * their list. Recorded on the incident timeline and in the audit trail as
   * the twin's rule, not as a person.
   */
  async function flagFollowUp(order: WorkOrder, finding: { reason: string; reading: string | null }): Promise<WorkOrder> {
    const latest = (await deps.store.getWorkOrder(order.tenantId, order.id)) ?? order;
    if (latest.status !== 'completed' || !latest.completedAt) return latest;
    if (latest.followUp && latest.followUp.completedAt === latest.completedAt) return latest; // once per completion
    const at = stamp();
    const followUp: WorkOrderFollowUp = {
      state: 'needs-another-look', at, reason: finding.reason, reading: finding.reading, completedAt: latest.completedAt,
      count: (latest.followUp?.count ?? 0) + 1,
    };
    const next: WorkOrder = { ...latest, followUp };
    await deps.store.saveWorkOrder(next);
    await timeline(next, [`Needs another look — ${finding.reason}${finding.reading ? ` (${finding.reading})` : ''}. Sent back to ${next.assignee?.name ?? 'the technician'}.`], RULE_ACTOR, at, `follow-up|${latest.completedAt}`);
    await deps.audit({
      tenantId: next.tenantId,
      actorLabel: RULE_ACTOR,
      action: 'workorder.needs_another_look',
      target: { type: 'work_order', id: next.id },
      buildingId: next.buildingId,
      detail: { incidentId: next.incidentId, rule: 'still out of limits after the verification period', reason: finding.reason, reading: finding.reading, completedAt: latest.completedAt, count: followUp.count },
    });
    return next;
  }

  /** The readings came back inside limits before anybody reopened the job: the flag is withdrawn (the job was and stays completed). */
  async function clearFollowUp(order: WorkOrder): Promise<WorkOrder> {
    const latest = (await deps.store.getWorkOrder(order.tenantId, order.id)) ?? order;
    if (latest.followUp?.state !== 'needs-another-look') return latest;
    const at = stamp();
    const next: WorkOrder = { ...latest, followUp: { ...latest.followUp, state: 'cleared', clearedAt: at } };
    await deps.store.saveWorkOrder(next);
    await timeline(next, ['No second look needed — the readings returned inside limits.'], RULE_ACTOR, at, `follow-up-cleared|${latest.followUp.completedAt}`);
    await deps.audit({
      tenantId: next.tenantId,
      actorLabel: RULE_ACTOR,
      action: 'workorder.needs_another_look_cleared',
      target: { type: 'work_order', id: next.id },
      buildingId: next.buildingId,
      detail: { incidentId: next.incidentId, rule: 'readings returned inside limits' },
    });
    return next;
  }

  /**
   * The technician takes a flagged job back. The only way out of `completed`:
   * it needs the twin's "needs another look" flag, and it goes through the
   * maintenance system — reopening the same job there when the system can,
   * otherwise creating a follow-up job linked to the same incident.
   */
  async function reopen(s: Session, order: WorkOrder): Promise<WorkOrder> {
    if (order.followUp?.state !== 'needs-another-look' || !canReopenWorkOrder(order.status)) {
      throw new ConflictError(
        order.status === 'completed'
          ? 'This job is completed. It can only be reopened when the readings are still out of limits after the fix.'
          : `A work order that is ${STATUS_WORDS[order.status]} cannot be reopened`,
      );
    }
    const connector = deps.connector(order.externalSystem);
    if (!connector || !order.externalId) throw new ConflictError('The maintenance system that holds this work order is not connected');
    const actor = s.user.name;
    const reason = `${order.followUp.reason}${order.followUp.reading ? ` (${order.followUp.reading})` : ''}`;
    const at = stamp();
    let result: WorkOrder;
    let followUpOrder: WorkOrder | null = null;
    try {
      if (connector.reopenWorkOrder) {
        const update = await connector.reopenWorkOrder(order.externalId, { actor, reason });
        const applied = await absorb(order, update, actor, 'action');
        if (applied.order.status !== 'in_progress') throw new ConflictError(`${connector.label} did not reopen this job`);
        result = { ...applied.order, followUp: { ...order.followUp, state: 'reopened', reopenedAt: at, reopenedBy: actor } };
        await deps.store.saveWorkOrder(result);
      } else {
        // This system cannot reopen a finished job: a follow-up job, linked to the same incident.
        const update = await connector.createWorkOrder({
          tenantId: order.tenantId,
          buildingId: order.buildingId,
          incidentId: order.incidentId ?? null,
          title: `Follow-up: ${order.title}`.slice(0, 200),
          description: `FOLLOW-UP of ${order.externalId} — ${reason}.\n\n${order.description}`.slice(0, 6000),
          priority: order.priority,
          location: null,
          affectedEquipmentIds: [],
          requestedBy: actor,
          twinUrl: null,
          assignee: order.assignee,
        });
        const blank: WorkOrder = {
          ...structuredClone(order),
          id: globalThis.crypto.randomUUID(),
          externalId: update.externalId,
          externalUrl: update.externalUrl ?? null,
          title: `Follow-up: ${order.title}`.slice(0, 200),
          description: `FOLLOW-UP of ${order.externalId} — ${reason}.\n\n${order.description}`.slice(0, 6000),
          status: 'requested',
          eta: null, notes: [], attachments: [], labourHours: null,
          createdAt: at, updatedAt: update.updatedAt, completedAt: null, syncedAt: at,
          followUp: { ...order.followUp, state: 'reopened', reopenedAt: at, reopenedBy: actor },
        };
        followUpOrder = applyUpdate(blank, update, at, { initial: true }).order;
        await deps.store.insertWorkOrder(followUpOrder);
        if (order.incidentId) await deps.store.relinkIncidentWorkOrder(order.tenantId, order.incidentId, order.id, followUpOrder.id, at);
        const closed: WorkOrder = { ...order, followUp: { ...order.followUp, state: 'reopened', reopenedAt: at, reopenedBy: actor, followUpWorkOrderId: followUpOrder.id } };
        await deps.store.saveWorkOrder(closed);
        await timeline(followUpOrder, [`Follow-up work order ${followUpOrder.externalId ?? ''} created in ${connector.label} — the readings were still out of limits after the fix`], actor, at, `follow-up-order|${followUpOrder.id}`);
        result = followUpOrder;
      }
    } catch (err) {
      const status = (err as { status?: unknown }).status;
      if (err instanceof PlatformError) throw err;
      if (typeof status === 'number' && status >= 400 && status < 500) throw new ConflictError((err as Error).message);
      throw err;
    }
    await deps.audit({
      session: s,
      action: 'workorder.reopen',
      target: { type: 'work_order', id: order.id },
      buildingId: order.buildingId,
      detail: {
        incidentId: order.incidentId, from: 'completed', to: result.status, reason, sessionId: s.id,
        ...(followUpOrder ? { followUpWorkOrderId: followUpOrder.id } : {}),
      },
    });
    return result;
  }

  return {
    syncIfStale,

    /** Who a work order can be sent to. */
    async technicians(session: Session | null): Promise<Technician[]> {
      const s = requirePermission(session, 'workorders.dispatch');
      if (deps.prepareTechnicians) await deps.prepareTechnicians(s.tenantId).catch((err) => log('work orders: could not prepare the demo technician', err));
      return deps.store.listTechnicians(s.tenantId);
    },

    /** Sends a new work order to the maintenance system and stores the mirror. */
    async dispatch(session: Session | null, input: DispatchInput, context: NewOrderContext): Promise<WorkOrder> {
      const s = requirePermission(session, 'workorders.dispatch');
      const connector = deps.connector(deps.defaultSystem);
      if (!connector) throw new ConflictError('No maintenance system is connected');
      if (deps.prepareTechnicians) await deps.prepareTechnicians(s.tenantId).catch(() => undefined);
      const technician = (await deps.store.listTechnicians(s.tenantId)).find((t) => t.id === input.assigneeUserId);
      if (!technician) throw new BadRequestError('Pick a technician of this organisation');

      const at = stamp();
      const update = await connector.createWorkOrder({
        tenantId: s.tenantId,
        buildingId: context.buildingId,
        incidentId: context.incidentId,
        title: input.title,
        description: input.description,
        priority: input.priority,
        location: context.location,
        affectedEquipmentIds: context.affectedEquipmentIds,
        requestedBy: s.user.name,
        twinUrl: context.twinUrl,
        assignee: { userId: technician.id, name: technician.name, externalId: technician.id },
      });
      const blank: WorkOrder = {
        id: globalThis.crypto.randomUUID(),
        tenantId: s.tenantId,
        buildingId: context.buildingId,
        incidentId: context.incidentId,
        externalSystem: connector.system,
        externalId: update.externalId,
        externalUrl: update.externalUrl ?? null,
        title: input.title,
        description: input.description,
        priority: input.priority,
        status: 'requested',
        assignee: { userId: technician.id, name: technician.name, externalId: technician.id },
        eta: null,
        notes: [],
        attachments: [],
        labourHours: null,
        createdAt: at,
        // The maintenance system's clock from here on: every later report is compared with it.
        updatedAt: update.updatedAt,
        completedAt: null,
        syncedAt: at,
        followUp: null,
      };
      const order = applyUpdate(blank, update, at, { initial: true }).order;
      await deps.store.insertWorkOrder(order);
      await deps.audit({
        session: s,
        action: 'workorder.dispatch',
        target: { type: 'work_order', id: order.id },
        buildingId: order.buildingId,
        detail: { incidentId: order.incidentId, system: order.externalSystem, externalId: order.externalId, assignee: technician.id, priority: order.priority },
      });
      return order;
    },

    async get(session: Session | null, id: string): Promise<WorkOrder> {
      const s = requirePermission(session, 'view');
      const order = await deps.store.getWorkOrder(s.tenantId, id);
      if (!order) throw new NotFoundError();
      return syncIfStale(order);
    },

    /**
     * Work orders of the tenant. `assignee`: a user id, or "me". A role that
     * cannot dispatch (a technician) always gets its own list, whatever it asks for.
     */
    async list(session: Session | null, filter: { assignee?: string | null } = {}): Promise<WorkOrder[]> {
      const s = requirePermission(session, 'view');
      const wanted = filter.assignee === 'me' ? s.user.id : filter.assignee || undefined;
      const assigneeUserId = ownOnly(s) ? s.user.id : wanted;
      const orders = await deps.store.listWorkOrders(s.tenantId, assigneeUserId ? { assigneeUserId } : {});
      // Refresh the ones still open (bounded: a list is short, and each refresh is one small request).
      return Promise.all(orders.map((o, i) => (i < 10 ? syncIfStale(o) : o)));
    },

    /**
     * A technician's change, written to the maintenance system and then to the mirror.
     *
     * A status change is checked HERE against the transition rules before
     * anything is sent (the maintenance system checks again by its own rules),
     * and it is recorded with who made it: the audit entry carries the user,
     * their session and the change; the incident timeline names the person.
     */
    async act(session: Session | null, id: string, action: TechAction): Promise<WorkOrder> {
      const s = requirePermission(session, 'workorders.update');
      const order = await deps.store.getWorkOrder(s.tenantId, id);
      if (!order) throw new NotFoundError();
      if (ownOnly(s) && order.assignee?.userId !== s.user.id) throw new PermissionDeniedError('workorders.update');
      if (action.type === 'reopen') return reopen(s, order);
      if (isWorkOrderFinal(order.status)) throw new ConflictError(`This work order is ${order.status} and can no longer be changed`);
      const connector = deps.connector(order.externalSystem);
      if (!connector || !order.externalId) throw new ConflictError('The maintenance system that holds this work order is not connected');

      const actor = s.user.name;
      const target: Partial<Record<TechAction['type'], WorkOrderStatus>> = { accept: 'assigned', start: 'in_progress', hold: 'on_hold', complete: 'completed' };
      const to = target[action.type];
      if (to && to !== order.status && !canTransitionWorkOrder(order.status, to)) {
        throw new ConflictError(`A work order that is ${STATUS_WORDS[order.status]} cannot be set to ${STATUS_WORDS[to]}`);
      }
      let result: WorkOrder;
      try {
        if (action.type === 'note') {
          const added = await connector.addNote(order.externalId, { author: actor, body: action.body });
          // The mirror as it is now (the system may have reported this note, or something else, meanwhile).
          const next = (await deps.store.getWorkOrder(s.tenantId, id)) ?? structuredClone(order);
          if (!next.notes.some((n) => n.externalId === added.externalId)) {
            next.notes.push({
              id: stableId('won', `${order.id}|${added.externalId}`),
              workOrderId: order.id,
              author: actor,
              authorUserId: s.user.id,
              body: action.body,
              source: 'twin',
              externalId: added.externalId,
              createdAt: added.createdAt,
            });
          }
          next.updatedAt = added.createdAt > next.updatedAt ? added.createdAt : next.updatedAt;
          next.syncedAt = stamp();
          await deps.store.saveWorkOrder(next);
          result = next;
        } else {
          if (!connector.updateWorkOrder) throw new ConflictError(`${connector.label} only accepts notes from here; make this change in ${connector.label} itself`);
          const change: WorkOrderChange = {
            actor,
            ...(to ? { status: to } : {}),
            ...(action.type === 'eta' ? { eta: action.eta } : {}),
            ...(action.type === 'hours' ? { addLabourHours: action.hours } : {}),
            ...(action.type === 'parts' ? { parts: action.parts } : {}),
            ...(action.type === 'photo' ? { attachment: { name: action.name, contentType: action.contentType, sizeBytes: action.sizeBytes ?? null } } : {}),
          };
          const update = await connector.updateWorkOrder(order.externalId, change);
          // The system may already have reported this change through its webhook: `absorb` reads the mirror again first.
          result = (await absorb(order, update, actor, 'action')).order;
        }
      } catch (err) {
        const status = (err as { status?: unknown }).status;
        if (err instanceof PlatformError) throw err;
        if (typeof status === 'number' && status >= 400 && status < 500) throw new ConflictError((err as Error).message);
        throw err;
      }
      await deps.audit({
        session: s,
        action: `workorder.${action.type}`,
        target: { type: 'work_order', id: order.id },
        buildingId: order.buildingId,
        detail: {
          incidentId: order.incidentId, status: result.status,
          ...(to ? { from: order.status, to: result.status } : {}),
          // Several people can share one account (the demo personas): the session tells them apart.
          sessionId: s.id,
          ...(action.type === 'eta' ? { eta: action.eta } : {}), ...(action.type === 'hours' ? { hours: action.hours } : {}),
        },
      });
      return result;
    },

    flagFollowUp,
    clearFollowUp,

    /**
     * `POST /api/workorders/webhook/<system>`: a maintenance system reporting a
     * change. Authenticated by the connector (`parseWebhook`), not by a session.
     */
    async webhook(system: string, request: Request): Promise<{ status: 200 | 401 | 404; body: Record<string, unknown> }> {
      const connector = deps.connector(system);
      if (!connector?.parseWebhook) return { status: 404, body: { error: 'Unknown maintenance system' } };
      const update = await connector.parseWebhook(request);
      if (!update) return { status: 401, body: { error: 'Not accepted' } };
      const order = await deps.store.findWorkOrderByExternal(connector.system, update.externalId);
      // Answered like any other: a caller holding the token learns nothing new, and a retry would not help.
      if (!order) return { status: 404, body: { error: 'Unknown work order' } };
      const before = order.status;
      // On the timeline: the person the system names, else the system itself.
      const { order: result, changed } = await absorb(order, update, update.changedBy ?? connector.label, 'webhook', false);
      if (changed) {
        await deps.audit({
          tenantId: order.tenantId,
          actorLabel: connector.label,
          action: 'workorder.sync',
          target: { type: 'work_order', id: order.id },
          buildingId: order.buildingId,
          detail: { via: 'webhook', system: connector.system, from: before, to: result.status, ...(update.changedBy ? { changedBy: update.changedBy } : {}) },
        });
      }
      return { status: 200, body: { ok: true, workOrderId: order.id, status: result.status } };
    },

    /**
     * Removes TEST work orders: the mirrors the store deleted (it only ever
     * deletes work orders of simulated incidents held in a test system — see
     * `HandoffStore`) and their rows in the stand-in maintenance system.
     */
    async removeFromTestSystems(removed: RemovedWorkOrder[]): Promise<number> {
      return removeFromTestSystems(removed);
    },

    /**
     * "Clear completed test jobs" (Demo Maintenance): removes the finished work
     * orders of SIMULATED incidents that are held in a test system, in the
     * mirror and in that system. Jobs of real alarms, open jobs and jobs in a
     * real maintenance system are never touched.
     */
    async clearCompletedTestJobs(session: Session | null): Promise<{ removed: number }> {
      const s = requirePermission(session, 'integrations.manage');
      const systems = deps.testSystems ?? [];
      if (systems.length === 0) return { removed: 0 };
      const removed = await deps.store.deleteFinishedTestWorkOrders(s.tenantId, systems);
      await removeFromTestSystems(removed);
      await deps.audit({
        session: s,
        action: 'workorder.test_clear',
        target: { type: 'work_order', id: null },
        detail: { removed: removed.length, systems, what: 'completed and cancelled test jobs of simulated incidents', sessionId: s.id },
      });
      return { removed: removed.length };
    },
  };
}

export type WorkOrderService = ReturnType<typeof createWorkOrderService>;

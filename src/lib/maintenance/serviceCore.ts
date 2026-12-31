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
  isWorkOrderFinal,
  requirePermission,
  WorkOrderPrioritySchema,
  type AuditRecorder,
  type MaintenanceConnector,
  type Session,
  type WorkOrder,
  type WorkOrderChange,
  type WorkOrderStatus,
  type WorkOrderUpdate,
} from '@/lib/platform';
import { stableId } from '@/lib/incidents/grouping';
import type { HandoffStore, Technician } from '@/lib/incidents/store';
import type { IncidentEvent } from '@/lib/incidents/types';

/** A mirrored work order older than this is refreshed from the maintenance system when it is read. */
export const SYNC_AFTER_MS = 30_000;

/** What a technician can do from the twin's "My work" screens. */
export const TechActionSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('accept') }),
  z.object({ type: z.literal('start') }),
  z.object({ type: z.literal('hold') }),
  z.object({ type: z.literal('complete') }),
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

/**
 * Merges what the maintenance system reports into the mirror. Absent fields
 * are unchanged; notes are matched by their id there, so a repeated delivery
 * changes nothing. Returns what changed, in words, for the incident timeline
 * (`{time:<ISO>}` is rendered in the reader's time zone).
 */
export function applyUpdate(order: WorkOrder, update: WorkOrderUpdate, syncedAt: string): { order: WorkOrder; changed: boolean; events: string[] } {
  const next: WorkOrder = structuredClone(order);
  const events: string[] = [];
  if (update.externalUrl !== undefined && update.externalUrl !== next.externalUrl) next.externalUrl = update.externalUrl;
  if (update.status && update.status !== next.status) {
    next.status = update.status;
    if (update.status === 'completed') next.completedAt = update.updatedAt;
    events.push(STATUS_EVENT[update.status]);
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
  return { order: next, changed, events };
}

export interface WorkOrderServiceDeps {
  store: HandoffStore;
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
   * mirror was checked just now, even when nothing changed.
   */
  async function absorb(order: WorkOrder, update: WorkOrderUpdate, actor: string, touch = true): Promise<{ order: WorkOrder; changed: boolean }> {
    const result = applyUpdate(order, update, stamp());
    if (result.changed || touch) await deps.store.saveWorkOrder(result.order);
    await timeline(result.order, result.events, actor, update.updatedAt, update.updatedAt);
    return { order: result.order, changed: result.changed };
  }

  async function syncIfStale(order: WorkOrder): Promise<WorkOrder> {
    if (isWorkOrderFinal(order.status) || !order.externalId) return order;
    if (order.syncedAt && now() - Date.parse(order.syncedAt) < syncAfter) return order;
    const connector = deps.connector(order.externalSystem);
    if (!connector) return order;
    try {
      const update = await connector.getWorkOrder(order.externalId);
      if (!update) return order;
      return (await absorb(order, update, connector.label)).order;
    } catch (err) {
      // The mirror is shown as it is, with its age.
      log('work orders: sync failed, showing the stored copy', err);
      return order;
    }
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
        updatedAt: at,
        completedAt: null,
        syncedAt: at,
      };
      const order = applyUpdate(blank, update, at).order;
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

    /** A technician's change, written to the maintenance system and then to the mirror. */
    async act(session: Session | null, id: string, action: TechAction): Promise<WorkOrder> {
      const s = requirePermission(session, 'workorders.update');
      const order = await deps.store.getWorkOrder(s.tenantId, id);
      if (!order) throw new NotFoundError();
      if (ownOnly(s) && order.assignee?.userId !== s.user.id) throw new PermissionDeniedError('workorders.update');
      if (isWorkOrderFinal(order.status)) throw new ConflictError(`This work order is ${order.status} and can no longer be changed`);
      const connector = deps.connector(order.externalSystem);
      if (!connector || !order.externalId) throw new ConflictError('The maintenance system that holds this work order is not connected');

      const actor = s.user.name;
      let result: WorkOrder;
      try {
        if (action.type === 'note') {
          const added = await connector.addNote(order.externalId, { author: actor, body: action.body });
          const next = structuredClone(order);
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
          const target: Partial<Record<TechAction['type'], WorkOrderStatus>> = { accept: 'assigned', start: 'in_progress', hold: 'on_hold', complete: 'completed' };
          const change: WorkOrderChange = {
            actor,
            ...(target[action.type] ? { status: target[action.type] } : {}),
            ...(action.type === 'eta' ? { eta: action.eta } : {}),
            ...(action.type === 'hours' ? { addLabourHours: action.hours } : {}),
            ...(action.type === 'parts' ? { parts: action.parts } : {}),
            ...(action.type === 'photo' ? { attachment: { name: action.name, contentType: action.contentType, sizeBytes: action.sizeBytes ?? null } } : {}),
          };
          const update = await connector.updateWorkOrder(order.externalId, change);
          // The system may already have reported this change through its webhook: read the mirror again first.
          const latest = (await deps.store.getWorkOrder(s.tenantId, id)) ?? order;
          result = (await absorb(latest, update, actor)).order;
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
        detail: { incidentId: order.incidentId, status: result.status, ...(action.type === 'eta' ? { eta: action.eta } : {}), ...(action.type === 'hours' ? { hours: action.hours } : {}) },
      });
      return result;
    },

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
      const { order: result, changed } = await absorb(order, update, connector.label, false);
      if (changed) {
        await deps.audit({
          tenantId: order.tenantId,
          actorLabel: connector.label,
          action: 'workorder.sync',
          target: { type: 'work_order', id: order.id },
          buildingId: order.buildingId,
          detail: { via: 'webhook', system: connector.system, from: before, to: result.status },
        });
      }
      return { status: 200, body: { ok: true, workOrderId: order.id, status: result.status } };
    },
  };
}

export type WorkOrderService = ReturnType<typeof createWorkOrderService>;

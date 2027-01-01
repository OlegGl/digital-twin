/**
 * "Demo Maintenance" — a stand-in for the customer's maintenance (work order)
 * system, so the handoff can be shown end to end without one. EVERYTHING IN IT
 * IS TEST DATA. It behaves like an outside system: it has its own ids, its own
 * tables, its own API (`/api/maintenance/mock/*`), and it reports changes back
 * to the twin through the webhook path (`notify`), exactly as a real system
 * would call `POST /api/workorders/webhook/<system>`.
 *
 * Pure logic over a `MockStore`; Postgres is `./pgStore.ts`.
 */
import { z } from 'zod';
import {
  WORK_ORDER_TRANSITIONS,
  canReopenWorkOrder,
  type NewWorkOrder,
  type WorkOrderAttachment,
  type WorkOrderPriority,
  type WorkOrderStatus,
  type WorkOrderUpdate,
} from '@/lib/platform';

export const MOCK_SYSTEM = 'mock';
export const MOCK_LABEL = 'Demo Maintenance';
export const MOCK_BANNER =
  'Demo Maintenance is a built-in stand-in for your real maintenance system. Everything in it is test data. In a live installation this is your own work order system, connected to the twin.';

export interface MockNote {
  id: string;
  author: string;
  body: string;
  createdAt: string;
}

/** A work order as the mock system holds it. */
export interface MockOrder {
  id: string;
  /** Which customer of the mock system raised it (the twin's tenant id). */
  customerRef: string;
  title: string;
  description: string;
  priority: WorkOrderPriority;
  status: WorkOrderStatus;
  location: string | null;
  requestedBy: string;
  twinUrl: string | null;
  /** The technician's id in THIS system. The demo uses the twin's user id, as a real integration would map people. */
  assigneeId: string | null;
  assigneeName: string | null;
  eta: string | null;
  labourHours: number | null;
  parts: string | null;
  notes: MockNote[];
  attachments: WorkOrderAttachment[];
  createdAt: string;
  updatedAt: string;
  completedAt: string | null;
  /** Who made the latest change (display name) — reported to the twin with every update. */
  lastActor?: string | null;
}

export interface MockStore {
  insert(order: MockOrder): Promise<void>;
  save(order: MockOrder): Promise<void>;
  get(id: string): Promise<MockOrder | null>;
  list(customerRef: string): Promise<MockOrder[]>;
  /** Deletes the given orders of one customer; returns how many were there. */
  remove(customerRef: string, ids: string[]): Promise<number>;
}

export class MemoryMockStore implements MockStore {
  orders = new Map<string, MockOrder>();
  async insert(order: MockOrder) {
    this.orders.set(order.id, structuredClone(order));
  }
  async save(order: MockOrder) {
    this.orders.set(order.id, structuredClone(order));
  }
  async get(id: string) {
    const hit = this.orders.get(id);
    return hit ? structuredClone(hit) : null;
  }
  async list(customerRef: string) {
    return [...this.orders.values()].filter((o) => o.customerRef === customerRef).sort((a, b) => b.createdAt.localeCompare(a.createdAt)).map((o) => structuredClone(o));
  }
  async remove(customerRef: string, ids: string[]) {
    let n = 0;
    for (const id of ids) if (this.orders.get(id)?.customerRef === customerRef && this.orders.delete(id)) n++;
    return n;
  }
}

const Iso = z.string().datetime({ offset: true });

/** What can be done to a work order in the mock system (by its technician or back office). */
export const MockActionSchema = z.discriminatedUnion('type', [
  /** The technician takes the job: requested → assigned. */
  z.object({ type: z.literal('accept'), actor: z.string().min(1).max(80), actorId: z.string().max(80).optional() }),
  z.object({ type: z.literal('status'), status: z.enum(['assigned', 'in_progress', 'on_hold', 'completed', 'cancelled']), actor: z.string().min(1).max(80) }),
  z.object({ type: z.literal('eta'), eta: Iso.nullable(), actor: z.string().min(1).max(80) }),
  z.object({ type: z.literal('note'), body: z.string().trim().min(1).max(2000), actor: z.string().min(1).max(80) }),
  /** Photo METADATA only — the demo hosting has no file storage. */
  z.object({
    type: z.literal('photo'),
    name: z.string().trim().min(1).max(200),
    contentType: z.string().min(1).max(100),
    sizeBytes: z.number().int().nonnegative().max(1_000_000_000).nullable().optional(),
    actor: z.string().min(1).max(80),
  }),
  z.object({ type: z.literal('hours'), hours: z.number().positive().max(24), actor: z.string().min(1).max(80) }),
  z.object({ type: z.literal('parts'), parts: z.string().trim().min(1).max(500), actor: z.string().min(1).max(80) }),
  /** A completed job is taken up again (completed → in progress) — the only action a finished job accepts. */
  z.object({ type: z.literal('reopen'), reason: z.string().trim().min(1).max(500), actor: z.string().min(1).max(80) }),
]);
export type MockAction = z.infer<typeof MockActionSchema>;

export class MockMaintenanceError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
    this.name = 'MockMaintenanceError';
  }
}

const STATUS_WORDS: Record<WorkOrderStatus, string> = {
  requested: 'requested', assigned: 'accepted', in_progress: 'in progress', on_hold: 'on hold', completed: 'completed', cancelled: 'cancelled',
};

/** The mock system's view of an order, in the shape the twin understands. */
export function toUpdate(o: MockOrder): WorkOrderUpdate {
  return {
    externalId: o.id,
    externalUrl: `/tech/demo-maintenance?wo=${encodeURIComponent(o.id)}`,
    status: o.status,
    assignee: o.assigneeName ? { userId: o.assigneeId, name: o.assigneeName, externalId: o.assigneeId } : null,
    eta: o.eta,
    labourHours: o.labourHours,
    notes: o.notes.map((n) => ({ externalId: n.id, author: n.author, body: n.body, createdAt: n.createdAt })),
    attachments: o.attachments,
    updatedAt: o.updatedAt,
    ...(o.lastActor ? { changedBy: o.lastActor } : {}),
  };
}

export interface MockMaintenanceDeps {
  store: MockStore;
  /** Reports a change back to the twin (the webhook). A failure here never fails the change itself. */
  notify?: (update: WorkOrderUpdate) => Promise<void>;
  now?: () => number;
  newId?: () => string;
}

export function createMockMaintenance(deps: MockMaintenanceDeps) {
  const now = deps.now ?? Date.now;
  const newId = deps.newId ?? (() => globalThis.crypto.randomUUID());
  const stamp = () => new Date(now()).toISOString();
  let notify = deps.notify;

  async function changed(order: MockOrder): Promise<MockOrder> {
    await deps.store.save(order);
    if (notify) {
      try {
        await notify(toUpdate(order));
      } catch (err) {
        console.warn('[demo-maintenance] could not notify the twin; it will catch up on its next sync', err);
      }
    }
    return order;
  }

  return {
    /** Where changes are reported to — set once by the wiring (`../service.ts`). */
    setNotify(fn: (update: WorkOrderUpdate) => Promise<void>) {
      notify = fn;
    },

    async create(input: NewWorkOrder): Promise<MockOrder> {
      const at = stamp();
      const order: MockOrder = {
        id: `DM-${newId().replace(/-/g, '').slice(0, 8).toUpperCase()}`,
        customerRef: input.tenantId,
        title: input.title,
        description: input.description ?? '',
        priority: input.priority,
        status: 'requested',
        location: input.location ?? null,
        requestedBy: input.requestedBy,
        twinUrl: input.twinUrl ?? null,
        assigneeId: input.assignee?.userId ?? input.assignee?.externalId ?? null,
        assigneeName: input.assignee?.name ?? null,
        eta: null,
        labourHours: null,
        parts: null,
        notes: [],
        attachments: [],
        createdAt: at,
        updatedAt: at,
        completedAt: null,
        lastActor: input.requestedBy,
      };
      await deps.store.insert(order);
      return order;
    },

    get: (id: string) => deps.store.get(id),
    list: (customerRef: string) => deps.store.list(customerRef),
    /** Deletes orders of one customer (clearing test jobs). Nothing is reported to the twin: the caller removes its mirror. */
    remove: (customerRef: string, ids: string[]) => (ids.length > 0 ? deps.store.remove(customerRef, ids) : Promise.resolve(0)),

    async act(id: string, action: MockAction): Promise<MockOrder> {
      const order = await deps.store.get(id);
      if (!order) throw new MockMaintenanceError('Work order not found', 404);
      if (action.type === 'reopen') {
        if (!canReopenWorkOrder(order.status)) {
          throw new MockMaintenanceError(`Only a completed work order can be reopened — this one is ${STATUS_WORDS[order.status]}`, 409);
        }
      } else if (order.status === 'completed' || order.status === 'cancelled') {
        throw new MockMaintenanceError(`This work order is ${STATUS_WORDS[order.status]} and can no longer be changed`, 409);
      }
      const at = stamp();
      const note = (body: string, author = action.actor): MockNote => ({ id: `N-${newId().replace(/-/g, '').slice(0, 10)}`, author, body, createdAt: at });
      const move = (to: WorkOrderStatus) => {
        if (order.status === to) return;
        if (!WORK_ORDER_TRANSITIONS[order.status].includes(to)) {
          throw new MockMaintenanceError(`A work order that is ${STATUS_WORDS[order.status]} cannot be set to ${STATUS_WORDS[to]}`, 409);
        }
        order.status = to;
        if (to === 'completed') order.completedAt = at;
      };

      switch (action.type) {
        case 'accept':
          move('assigned');
          if (!order.assigneeName) {
            order.assigneeName = action.actor;
            order.assigneeId = action.actorId ?? null;
          }
          break;
        case 'status':
          move(action.status);
          break;
        case 'eta':
          order.eta = action.eta;
          break;
        case 'note':
          order.notes.push(note(action.body));
          break;
        case 'photo':
          order.attachments.push({
            id: `A-${newId().replace(/-/g, '').slice(0, 10)}`,
            name: action.name,
            contentType: action.contentType,
            sizeBytes: action.sizeBytes ?? null,
            url: null,
            addedBy: action.actor,
            addedAt: at,
          });
          break;
        case 'hours':
          order.labourHours = Math.round(((order.labourHours ?? 0) + action.hours) * 100) / 100;
          break;
        case 'parts':
          order.parts = order.parts ? `${order.parts}; ${action.parts}` : action.parts;
          // The twin's work order has no parts field: it travels as a note.
          order.notes.push(note(`Parts used: ${action.parts}`));
          break;
        case 'reopen':
          order.status = 'in_progress';
          order.completedAt = null;
          order.notes.push(note(`Reopened: ${action.reason}`));
          break;
      }
      order.updatedAt = at;
      order.lastActor = action.actor;
      return changed(order);
    },
  };
}

export type MockMaintenance = ReturnType<typeof createMockMaintenance>;

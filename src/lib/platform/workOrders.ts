/**
 * Work orders live in an EXTERNAL maintenance system; the twin keeps a mirror
 * (for display and audit) and talks to that system through a
 * `MaintenanceConnector`. Contract only — team C owns the behaviour
 * (src/lib/maintenance), including the mock maintenance system.
 */
import { z } from 'zod';

const Iso = z.string().datetime({ offset: true });

/**
 * requested → assigned → in_progress ⇄ on_hold → completed
 * `cancelled` from any state that is not final; `completed` and `cancelled` are final —
 * except that a completed job can be REOPENED when the readings are still out of
 * limits after the fix (`WORK_ORDER_REOPEN_TRANSITIONS`).
 */
export const WORK_ORDER_STATUSES = ['requested', 'assigned', 'in_progress', 'on_hold', 'completed', 'cancelled'] as const;
export const WorkOrderStatusSchema = z.enum(WORK_ORDER_STATUSES);
export type WorkOrderStatus = z.infer<typeof WorkOrderStatusSchema>;

export const WORK_ORDER_TRANSITIONS: Record<WorkOrderStatus, readonly WorkOrderStatus[]> = {
  requested: ['assigned', 'in_progress', 'cancelled'],
  assigned: ['in_progress', 'on_hold', 'requested', 'cancelled'],
  in_progress: ['on_hold', 'completed', 'cancelled'],
  on_hold: ['in_progress', 'cancelled'],
  completed: [],
  cancelled: [],
};

/**
 * The one way out of `completed`: the readings were still out of limits after
 * the fix, the twin flagged the job ("needs another look") and it is REOPENED —
 * completed → in_progress. It is not part of the ordinary transitions on
 * purpose: nothing else may leave a final state. (`cancelled` stays final.)
 */
export const WORK_ORDER_REOPEN_TRANSITIONS: Partial<Record<WorkOrderStatus, readonly WorkOrderStatus[]>> = {
  completed: ['in_progress'],
};

/**
 * Whether a status change is allowed. `via: 'reopen'` asks about the reopen
 * path (above); the default is the ordinary work of a job.
 */
export function canTransitionWorkOrder(from: WorkOrderStatus, to: WorkOrderStatus, via: 'work' | 'reopen' = 'work'): boolean {
  if (via === 'reopen') return (WORK_ORDER_REOPEN_TRANSITIONS[from] ?? []).includes(to);
  return WORK_ORDER_TRANSITIONS[from].includes(to);
}

/** Whether a job in this status can be reopened for another look. */
export function canReopenWorkOrder(status: WorkOrderStatus): boolean {
  return canTransitionWorkOrder(status, 'in_progress', 'reopen');
}

/**
 * Whether `to` can be reached from `from` by ordinary transitions, in one step
 * or several. A maintenance system that is polled can move a job through
 * several states between two reads, so its reports are checked against this
 * rather than against a single step.
 */
export function canReachWorkOrder(from: WorkOrderStatus, to: WorkOrderStatus): boolean {
  if (from === to) return false; // not a change
  const seen = new Set<WorkOrderStatus>([from]);
  const queue: WorkOrderStatus[] = [from];
  while (queue.length > 0) {
    for (const next of WORK_ORDER_TRANSITIONS[queue.shift()!]) {
      if (next === to) return true;
      if (!seen.has(next)) {
        seen.add(next);
        queue.push(next);
      }
    }
  }
  return false;
}

export function isWorkOrderFinal(status: WorkOrderStatus): boolean {
  return status === 'completed' || status === 'cancelled';
}

export const WORK_ORDER_PRIORITIES = ['emergency', 'high', 'normal', 'low'] as const;
export const WorkOrderPrioritySchema = z.enum(WORK_ORDER_PRIORITIES);
export type WorkOrderPriority = z.infer<typeof WorkOrderPrioritySchema>;

export const WorkOrderAssigneeSchema = z.object({
  /** Our `User.id` when the technician has an account here; otherwise null. */
  userId: z.string().nullable().optional(),
  name: z.string().min(1),
  /** The person's id in the external system, if it has one. */
  externalId: z.string().nullable().optional(),
});
export type WorkOrderAssignee = z.infer<typeof WorkOrderAssigneeSchema>;

export const WorkOrderNoteSchema = z.object({
  id: z.string().min(1),
  workOrderId: z.string().min(1),
  /** Display name of who wrote it. */
  author: z.string().min(1),
  authorUserId: z.string().nullable().optional(),
  body: z.string().min(1),
  /** Written here ('twin') or received from the maintenance system ('external'). */
  source: z.enum(['twin', 'external']),
  /** The note's id in the external system (de-duplicates repeated deliveries). */
  externalId: z.string().nullable().optional(),
  createdAt: Iso,
});
export type WorkOrderNote = z.infer<typeof WorkOrderNoteSchema>;

/** Metadata only: the file itself stays in the maintenance system (or object storage later). */
export const WorkOrderAttachmentSchema = z.object({
  id: z.string().min(1),
  name: z.string().min(1),
  contentType: z.string().min(1),
  sizeBytes: z.number().int().nonnegative().nullable().optional(),
  url: z.string().nullable().optional(),
  addedBy: z.string().nullable().optional(),
  addedAt: Iso,
});
export type WorkOrderAttachment = z.infer<typeof WorkOrderAttachmentSchema>;

/**
 * "Needs another look": the job was completed, the verification period passed
 * and a reading of its incident is still out of limits. Set by the twin (it is
 * the one that sees the readings), shown to the technician, and ended either by
 * the technician reopening the job or by the readings returning inside limits.
 */
export const WorkOrderFollowUpSchema = z.object({
  /**
   * 'needs-another-look': flagged, the job is still completed.
   * 'reopened': the technician took it back (this job is in progress again, or a follow-up job was created).
   * 'cleared': the readings returned inside limits before anybody reopened it.
   */
  state: z.enum(['needs-another-look', 'reopened', 'cleared']),
  /** When it was flagged. */
  at: Iso,
  /** Why, in plain words. */
  reason: z.string().min(1),
  /** The reading that is still out of limits, as it was when flagged, e.g. "Walk-in Freezer 1: 14.2 °F (above 0 °F)". */
  reading: z.string().nullable().optional(),
  /** The completion this refers to (`WorkOrder.completedAt` then). */
  completedAt: Iso,
  /** How many times this job has been flagged. */
  count: z.number().int().positive(),
  reopenedAt: Iso.nullable().optional(),
  reopenedBy: z.string().nullable().optional(),
  clearedAt: Iso.nullable().optional(),
  /** When the maintenance system cannot reopen a job: the follow-up job created instead. */
  followUpWorkOrderId: z.string().nullable().optional(),
});
export type WorkOrderFollowUp = z.infer<typeof WorkOrderFollowUpSchema>;

export const WorkOrderSchema = z.object({
  id: z.string().min(1),
  tenantId: z.string().min(1),
  buildingId: z.string().min(1),
  incidentId: z.string().nullable().optional(),
  /** Which maintenance system holds it — a `MaintenanceConnector.system`, e.g. "mock". */
  externalSystem: z.string().min(1),
  /** Its id there; null until that system has accepted it. */
  externalId: z.string().nullable(),
  /** A link to open it in that system, if it offers one. */
  externalUrl: z.string().nullable().optional(),
  title: z.string().min(1),
  description: z.string().default(''),
  priority: WorkOrderPrioritySchema,
  status: WorkOrderStatusSchema,
  assignee: WorkOrderAssigneeSchema.nullable(),
  /** When the technician expects the fix to be done. */
  eta: Iso.nullable(),
  notes: z.array(WorkOrderNoteSchema),
  attachments: z.array(WorkOrderAttachmentSchema),
  labourHours: z.number().nonnegative().nullable(),
  createdAt: Iso,
  updatedAt: Iso,
  completedAt: Iso.nullable().optional(),
  /** When the mirror was last brought up to date from the external system. */
  syncedAt: Iso.nullable().optional(),
  /** Set when the readings were still out of limits after the fix (see `WorkOrderFollowUpSchema`). */
  followUp: WorkOrderFollowUpSchema.nullable().optional(),
});
export type WorkOrder = z.infer<typeof WorkOrderSchema>;

/** What the twin hands over when it dispatches. */
export const NewWorkOrderSchema = z.object({
  tenantId: z.string().min(1),
  buildingId: z.string().min(1),
  incidentId: z.string().nullable().optional(),
  title: z.string().min(1),
  description: z.string().default(''),
  priority: WorkOrderPrioritySchema,
  /** Where to go and what is affected — plain text for the technician. */
  location: z.string().nullable().optional(),
  affectedEquipmentIds: z.array(z.string()).default([]),
  requestedBy: z.string().min(1),
  /** A link back to the incident in the twin. */
  twinUrl: z.string().nullable().optional(),
  /** Who the dispatcher picked, if anyone; the external system may reassign. */
  assignee: WorkOrderAssigneeSchema.nullable().optional(),
});
export type NewWorkOrder = z.infer<typeof NewWorkOrderSchema>;

/** What the external system reports back — by poll or by webhook. Absent fields are unchanged. */
export const WorkOrderUpdateSchema = z.object({
  externalId: z.string().min(1),
  externalUrl: z.string().nullable().optional(),
  status: WorkOrderStatusSchema.optional(),
  assignee: WorkOrderAssigneeSchema.nullable().optional(),
  eta: Iso.nullable().optional(),
  labourHours: z.number().nonnegative().nullable().optional(),
  /** Notes as the external system has them; matched by `externalId`. */
  notes: z
    .array(z.object({ externalId: z.string().min(1), author: z.string().min(1), body: z.string().min(1), createdAt: Iso }))
    .optional(),
  attachments: z.array(WorkOrderAttachmentSchema).optional(),
  updatedAt: Iso,
  /** Who made the latest change, as the external system names them (display name) — for attribution. */
  changedBy: z.string().min(1).max(200).nullable().optional(),
});
export type WorkOrderUpdate = z.infer<typeof WorkOrderUpdateSchema>;

/**
 * A change the twin asks the external system to make on behalf of a technician
 * working from the twin's own screens. Absent fields are unchanged.
 */
export const WorkOrderChangeSchema = z.object({
  status: WorkOrderStatusSchema.optional(),
  eta: Iso.nullable().optional(),
  /** Hours to ADD to the labour log. */
  addLabourHours: z.number().positive().max(24).optional(),
  parts: z.string().max(500).optional(),
  /** Metadata of a photo or document (the file itself is not transferred here). */
  attachment: z.object({ name: z.string().min(1).max(200), contentType: z.string().min(1).max(100), sizeBytes: z.number().int().nonnegative().nullable().optional() }).optional(),
  /** Who made the change (display name). */
  actor: z.string().min(1),
});
export type WorkOrderChange = z.infer<typeof WorkOrderChangeSchema>;

/**
 * One external maintenance (work order) system. Implementations are plain
 * HTTPS clients — no vendor SDKs — and must be safe to call from a short
 * request-scoped function (no background work, no long polling).
 */
export interface MaintenanceConnector {
  /** Stable id stored as `WorkOrder.externalSystem`, e.g. "mock". */
  readonly system: string;
  /** Human name for the UI, e.g. "Mock maintenance system". */
  readonly label: string;
  /** Creates the work order there; returns its id (and whatever else is known at once). */
  createWorkOrder(input: NewWorkOrder): Promise<WorkOrderUpdate>;
  /** Poll: the current state there, or null if it no longer exists. */
  getWorkOrder(externalId: string): Promise<WorkOrderUpdate | null>;
  /** Adds a note there; returns the note's external id. */
  addNote(externalId: string, note: { author: string; body: string }): Promise<{ externalId: string; createdAt: string }>;
  /**
   * Writes a technician's change (status, ETA, hours, photo metadata) to the
   * external system and returns its state afterwards. Optional — a system that
   * is only written to from its own app leaves it out, and the twin then shows
   * the work order read-only apart from notes.
   */
  updateWorkOrder?(externalId: string, change: WorkOrderChange): Promise<WorkOrderUpdate>;
  /**
   * Reopens a COMPLETED work order there (completed → in progress) because the
   * readings were still out of limits after the fix, and returns its state
   * afterwards. Optional — for a system that cannot reopen a finished job the
   * twin creates a linked follow-up work order instead.
   */
  reopenWorkOrder?(externalId: string, input: { actor: string; reason: string }): Promise<WorkOrderUpdate>;
  /**
   * Webhook: verifies and decodes a pushed update. Optional — a system without
   * webhooks is polled lazily (on request) with `getWorkOrder`.
   * Returns null when the request is not authentic or not a work order update.
   */
  parseWebhook?(request: Request): Promise<WorkOrderUpdate | null>;
}

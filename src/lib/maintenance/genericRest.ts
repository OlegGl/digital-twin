/**
 * EXAMPLE — a connector to a maintenance system (CMMS) with a plain REST API.
 * It is NOT enabled (see `registry.ts`): the paths and field names below are
 * placeholders to be replaced with the vendor's, and nothing has been tested
 * against a real system.
 *
 * Adding a real system is this one file:
 *  1. copy it, set `system` / `label`, and adjust `GenericRestConfigSchema`;
 *  2. map the vendor's fields in `toUpdate` and its statuses in `STATUS_IN` / `STATUS_OUT`;
 *  3. verify the vendor's webhook signature in `parseWebhook`
 *     (or leave `parseWebhook` out: the twin then polls `getWorkOrder` lazily);
 *  4. add one entry to `CONNECTORS` in `registry.ts`.
 *
 * Rules a connector must keep (docs/PLATFORM.md §1): plain `fetch`, no vendor
 * SDK; one short request per call with a timeout; no background work; the
 * credential comes from the environment through a reference (`secretRef`,
 * e.g. "env:CMMS_API_TOKEN") and never appears in a response or a log.
 */
import { z } from 'zod';
import type { MaintenanceConnector, NewWorkOrder, WorkOrderChange, WorkOrderStatus, WorkOrderUpdate } from '@/lib/platform';
import { tokenMatches } from './mock/connector';

export const GenericRestConfigSchema = z.object({
  /** Base URL of the maintenance system's API, e.g. "https://cmms.example.com/api/v1". */
  baseUrl: z.string().url(),
  /** Where the API token is read from, e.g. "env:CMMS_API_TOKEN". */
  secretRef: z.string().regex(/^env:[A-Z][A-Z0-9_]*$/),
  /** Where the shared secret of the system's webhook is read from; omit when it has no webhooks. */
  webhookSecretRef: z.string().regex(/^env:[A-Z][A-Z0-9_]*$/).optional(),
  /** Give up on a request after this long (the hosting has short function limits). */
  timeoutMs: z.number().int().min(500).max(8000).default(4000),
  /** How to open a work order in the system's own app: "{id}" is replaced with its id there. */
  deepLink: z.string().optional(),
});
export type GenericRestConfig = z.infer<typeof GenericRestConfigSchema>;

const readSecret = (ref: string | undefined): string | null => (ref?.startsWith('env:') ? process.env[ref.slice(4)] ?? null : null);

/** The vendor's status words ↔ ours. Placeholders. */
const STATUS_IN: Record<string, WorkOrderStatus> = {
  open: 'requested', assigned: 'assigned', in_progress: 'in_progress', waiting: 'on_hold', done: 'completed', cancelled: 'cancelled',
};
const STATUS_OUT = Object.fromEntries(Object.entries(STATUS_IN).map(([theirs, ours]) => [ours, theirs])) as Record<WorkOrderStatus, string>;

type Remote = Record<string, unknown>;

export function createGenericRestConnector(rawConfig: unknown): MaintenanceConnector {
  const config = GenericRestConfigSchema.parse(rawConfig);

  async function call(path: string, init: RequestInit = {}): Promise<Remote | null> {
    const token = readSecret(config.secretRef);
    if (!token) throw new Error('The maintenance system credential is not configured');
    const res = await fetch(`${config.baseUrl.replace(/\/$/, '')}${path}`, {
      ...init,
      headers: { 'content-type': 'application/json', authorization: `Bearer ${token}`, ...(init.headers ?? {}) },
      signal: AbortSignal.timeout(config.timeoutMs),
      cache: 'no-store',
    });
    if (res.status === 404) return null;
    if (!res.ok) throw new Error(`Maintenance system answered ${res.status}`);
    return (await res.json()) as Remote;
  }

  const toUpdate = (r: Remote): WorkOrderUpdate => ({
    externalId: String(r.id),
    externalUrl: config.deepLink ? config.deepLink.replace('{id}', encodeURIComponent(String(r.id))) : null,
    status: STATUS_IN[String(r.status)] ?? undefined,
    assignee: r.assignee_name ? { name: String(r.assignee_name), externalId: r.assignee_id ? String(r.assignee_id) : null } : null,
    eta: typeof r.due_at === 'string' ? new Date(r.due_at).toISOString() : null,
    labourHours: typeof r.labour_hours === 'number' ? r.labour_hours : null,
    notes: Array.isArray(r.comments)
      ? (r.comments as Remote[]).map((c) => ({ externalId: String(c.id), author: String(c.author ?? 'Technician'), body: String(c.text ?? ''), createdAt: new Date(String(c.created_at)).toISOString() }))
      : undefined,
    updatedAt: new Date(String(r.updated_at ?? Date.now())).toISOString(),
  });

  return {
    system: 'generic-rest',
    label: 'Maintenance system (REST)',

    async createWorkOrder(input: NewWorkOrder) {
      const created = await call('/work-orders', {
        method: 'POST',
        body: JSON.stringify({
          title: input.title,
          description: input.description,
          priority: input.priority,
          location: input.location,
          requested_by: input.requestedBy,
          assignee_id: input.assignee?.externalId ?? null,
          reference_url: input.twinUrl,
        }),
      });
      if (!created) throw new Error('The maintenance system did not create the work order');
      return toUpdate(created);
    },

    async getWorkOrder(externalId: string) {
      const found = await call(`/work-orders/${encodeURIComponent(externalId)}`);
      return found ? toUpdate(found) : null;
    },

    async addNote(externalId: string, note: { author: string; body: string }) {
      const created = await call(`/work-orders/${encodeURIComponent(externalId)}/comments`, { method: 'POST', body: JSON.stringify({ author: note.author, text: note.body }) });
      if (!created) throw new Error('Work order not found in the maintenance system');
      return { externalId: String(created.id), createdAt: new Date(String(created.created_at ?? Date.now())).toISOString() };
    },

    async updateWorkOrder(externalId: string, change: WorkOrderChange) {
      const updated = await call(`/work-orders/${encodeURIComponent(externalId)}`, {
        method: 'PATCH',
        body: JSON.stringify({
          ...(change.status ? { status: STATUS_OUT[change.status] } : {}),
          ...(change.eta !== undefined ? { due_at: change.eta } : {}),
          ...(change.addLabourHours ? { add_labour_hours: change.addLabourHours } : {}),
          ...(change.parts ? { parts: change.parts } : {}),
          updated_by: change.actor,
        }),
      });
      if (!updated) throw new Error('Work order not found in the maintenance system');
      return toUpdate(updated);
    },

    async parseWebhook(request: Request) {
      const secret = readSecret(config.webhookSecretRef);
      // Replace with the vendor's scheme (usually an HMAC of the raw body).
      if (!secret || !tokenMatches(request.headers.get('x-webhook-token'), secret)) return null;
      try {
        const body = (await request.json()) as { work_order?: Remote };
        return body.work_order ? toUpdate(body.work_order) : null;
      } catch {
        return null;
      }
    },
  };
}

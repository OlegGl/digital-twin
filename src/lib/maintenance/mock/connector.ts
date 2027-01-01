/**
 * The twin's connector to the mock maintenance system. It is in the same
 * deployment, so it calls the mock's logic directly instead of over HTTP — the
 * only difference from a real connector (see `../genericRest.ts`), which would
 * `fetch` the vendor's API at the same points.
 */
import { createHash, timingSafeEqual } from 'node:crypto';
import { WorkOrderUpdateSchema, type MaintenanceConnector, type NewWorkOrder, type WorkOrderChange, type WorkOrderUpdate } from '@/lib/platform';
import { MOCK_LABEL, MOCK_SYSTEM, toUpdate, type MockMaintenance } from './system';

export const WEBHOOK_TOKEN_HEADER = 'x-maintenance-token';

let processSecret: string | null = null;

/**
 * The shared secret of the mock system's webhook. `MOCK_MAINTENANCE_WEBHOOK_TOKEN`
 * when set; otherwise derived from a server-only value so the demo needs no
 * configuration and the token is still not guessable from outside.
 */
export function mockWebhookToken(): string {
  const configured = process.env.MOCK_MAINTENANCE_WEBHOOK_TOKEN;
  if (configured) return configured;
  const seed = process.env.DATABASE_URL;
  if (seed) return createHash('sha256').update(`mock-maintenance-webhook|${seed}`).digest('hex');
  if (!processSecret) processSecret = globalThis.crypto.randomUUID() + globalThis.crypto.randomUUID();
  return processSecret;
}

export function tokenMatches(given: string | null, expected: string): boolean {
  if (!given) return false;
  const a = createHash('sha256').update(given).digest();
  const b = createHash('sha256').update(expected).digest();
  return timingSafeEqual(a, b);
}

/** The request the mock system sends to the twin's webhook endpoint when a work order changes. */
export function mockWebhookRequest(update: WorkOrderUpdate, token = mockWebhookToken()): Request {
  return new Request(`http://twin.internal/api/workorders/webhook/${MOCK_SYSTEM}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', [WEBHOOK_TOKEN_HEADER]: token },
    body: JSON.stringify({ event: 'workorder.updated', workOrder: update }),
  });
}

export function createMockConnector(mock: MockMaintenance, token: () => string = mockWebhookToken): MaintenanceConnector {
  return {
    system: MOCK_SYSTEM,
    label: MOCK_LABEL,

    async createWorkOrder(input: NewWorkOrder) {
      return toUpdate(await mock.create(input));
    },

    async getWorkOrder(externalId: string) {
      const order = await mock.get(externalId);
      return order ? toUpdate(order) : null;
    },

    async addNote(externalId: string, note: { author: string; body: string }) {
      const order = await mock.act(externalId, { type: 'note', body: note.body, actor: note.author });
      const added = order.notes[order.notes.length - 1];
      return { externalId: added.id, createdAt: added.createdAt };
    },

    async updateWorkOrder(externalId: string, change: WorkOrderChange) {
      let order = await mock.get(externalId);
      if (!order) throw new Error('Work order not found in the maintenance system');
      const actor = change.actor;
      if (change.status && change.status !== order.status) {
        order =
          change.status === 'assigned' && order.status === 'requested'
            ? await mock.act(externalId, { type: 'accept', actor })
            : change.status === 'requested'
              ? order
              : await mock.act(externalId, { type: 'status', status: change.status, actor });
      }
      if (change.eta !== undefined) order = await mock.act(externalId, { type: 'eta', eta: change.eta, actor });
      if (change.addLabourHours) order = await mock.act(externalId, { type: 'hours', hours: change.addLabourHours, actor });
      if (change.parts) order = await mock.act(externalId, { type: 'parts', parts: change.parts, actor });
      if (change.attachment) order = await mock.act(externalId, { type: 'photo', ...change.attachment, actor });
      return toUpdate(order);
    },

    async reopenWorkOrder(externalId: string, input: { actor: string; reason: string }) {
      return toUpdate(await mock.act(externalId, { type: 'reopen', reason: input.reason, actor: input.actor }));
    },

    async parseWebhook(request: Request) {
      if (!tokenMatches(request.headers.get(WEBHOOK_TOKEN_HEADER), token())) return null;
      let body: unknown;
      try {
        body = await request.json();
      } catch {
        return null;
      }
      const payload = body as { event?: unknown; workOrder?: unknown };
      if (payload?.event !== 'workorder.updated') return null;
      const parsed = WorkOrderUpdateSchema.safeParse(payload.workOrder);
      return parsed.success ? parsed.data : null;
    },
  };
}

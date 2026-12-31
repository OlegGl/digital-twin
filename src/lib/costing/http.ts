/**
 * Shared shape of the `/api/costs/*` route handlers. SERVER ONLY.
 */
import type { NextRequest } from 'next/server';
import { getSession, requirePermission, toErrorResponse, type Session } from '@/lib/platform/server';
import type { Rate } from './types';
import { costing, editRate, resetRate } from './server';

const NO_STORE = { 'Cache-Control': 'no-store' };

export const json = (body: unknown, status = 200) => Response.json(body, { status, headers: NO_STORE });

/** 401 / 403 / 404 / 400 as the platform reports them; anything else is a 500 that does not leak detail. */
export function failure(err: unknown, what: string): Response {
  const known = toErrorResponse(err);
  if (known) return known;
  console.error(`${what} failed:`, err);
  return json({ error: 'The request could not be completed' }, 500);
}

export async function readJson(request: NextRequest): Promise<unknown> {
  try {
    return await request.json();
  } catch {
    return undefined;
  }
}

/** GET (`financials.view`), PUT = edit one, POST = reset one to its demo default (both `costs.edit`). */
export function rateHandlers(source: Rate['source']) {
  const what = source === 'tariff' ? 'tariffs' : 'assumptions';
  const path = `/api/costs/${what}`;
  return {
    async GET(request: NextRequest) {
      try {
        const session: Session = requirePermission(await getSession(request), 'financials.view');
        const list = await costing.list(session.tenantId, source);
        return json({ [what]: list.rates, ...(list.degraded ? { degraded: list.degraded } : {}) });
      } catch (err) {
        return failure(err, `GET ${path}`);
      }
    },
    async PUT(request: NextRequest) {
      try {
        const session = requirePermission(await getSession(request), 'costs.edit');
        const body = await readJson(request);
        if (body === undefined) return json({ error: 'The request body must be JSON' }, 400);
        return json({ rate: await editRate(session, source, body) });
      } catch (err) {
        return failure(err, `PUT ${path}`);
      }
    },
    async POST(request: NextRequest) {
      try {
        const session = requirePermission(await getSession(request), 'costs.edit');
        const body = (await readJson(request)) as { action?: unknown; key?: unknown } | undefined;
        if (!body || body.action !== 'reset') return json({ error: 'Expected { "action": "reset", "key": "…" }' }, 400);
        return json({ rate: await resetRate(session, source, body.key) });
      } catch (err) {
        return failure(err, `POST ${path}`);
      }
    },
  };
}

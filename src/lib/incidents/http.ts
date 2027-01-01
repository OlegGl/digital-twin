/** Small helpers shared by the incident, work order and mock-maintenance route handlers. SERVER ONLY. */
import type { NextRequest } from 'next/server';
import { ZodError } from 'zod';
import { parseSimulation, parseSimulationHistory } from '@/lib/monitoring/scenarios';
import { SIM_COOKIE, SIM_HISTORY_COOKIE } from '@/lib/monitoring/types';
import { toErrorResponse } from '@/lib/platform';
import type { RequestContext } from './serviceCore';

const NO_STORE = { 'Cache-Control': 'no-store' };

/** The requester's simulator state (as for /api/alerts) and the clock. */
export function contextOf(request: NextRequest): RequestContext {
  return {
    simulation: parseSimulation(request.cookies.get(SIM_COOKIE)?.value),
    history: parseSimulationHistory(request.cookies.get(SIM_HISTORY_COOKIE)?.value),
    now: Date.now(),
  };
}

export const ok = (body: unknown, status = 200) => Response.json(body, { status, headers: NO_STORE });
export const bad = (error: string, status = 400) => Response.json({ error }, { status, headers: NO_STORE });

export async function jsonBody(request: Request): Promise<unknown> {
  try {
    return await request.json();
  } catch {
    throw new ZodError([{ code: 'custom', message: 'Body must be JSON', path: [], input: undefined }]);
  }
}

/** 401 / 403 / 404 / 409 from the platform's errors, 400 for a body that does not validate, else 500. */
export function fail(what: string, err: unknown): Response {
  const known = toErrorResponse(err);
  if (known) return known;
  if (err instanceof ZodError) return bad(err.issues.map((i) => i.message).join('; '));
  const status = (err as { status?: unknown })?.status;
  if (typeof status === 'number' && status >= 400 && status < 500) return bad((err as Error).message, status);
  console.error(`${what} failed:`, err);
  return bad('Something went wrong — nothing was changed', 500);
}

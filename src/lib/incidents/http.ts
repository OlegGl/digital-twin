/** Small helpers shared by the incident, work order and mock-maintenance route handlers. SERVER ONLY. */
import type { NextRequest } from 'next/server';
import { ZodError } from 'zod';
import { filterSimulation } from '@/lib/auth/simulation';
import { runWithSession } from '@/lib/auth/tenantContext';
import { parseSimulation, parseSimulationHistory } from '@/lib/monitoring/scenarios';
import { SIM_COOKIE, SIM_HISTORY_COOKIE } from '@/lib/monitoring/types';
import { toErrorResponse, type Action, type Session } from '@/lib/platform';
import { getSession, requirePermission } from '@/lib/platform/server';
import type { RequestContext } from './serviceCore';

const NO_STORE = { 'Cache-Control': 'no-store' };

/** Every simulator run id in the requester's cookies: the runs now in the simulator and the earlier ones of this browser. */
export function cookieRunIds(request: NextRequest): string[] {
  const simulation = parseSimulation(request.cookies.get(SIM_COOKIE)?.value);
  const history = parseSimulationHistory(request.cookies.get(SIM_HISTORY_COOKIE)?.value);
  return [...new Set([...Object.values(simulation).map((r) => r?.runId).filter((id): id is string => !!id), ...history])];
}

/**
 * The requester's simulator state (as for /api/alerts) and the clock. The
 * cookies are not taken at their word: a role without `simulator.run` gets
 * only the runs somebody with it registered (`src/lib/auth/simulation.ts`).
 */
export async function contextFor(session: Session, request: NextRequest): Promise<RequestContext> {
  const { simulation, history } = await filterSimulation(session, {
    simulation: parseSimulation(request.cookies.get(SIM_COOKIE)?.value),
    history: parseSimulationHistory(request.cookies.get(SIM_HISTORY_COOKIE)?.value),
  });
  return { simulation, history, now: Date.now() };
}

/**
 * What every incident / work order route starts with: the caller must hold
 * `action`, and `run` is executed with the caller's tenant as the current
 * scope (`runWithSession`) — the monitoring service, the building lookup and
 * the alert registry underneath all filter by it — and with the simulator
 * state that caller may see. Throws the platform's errors (see `fail`).
 */
export async function asCaller<T>(request: NextRequest, action: Action, run: (session: Session, ctx: RequestContext) => Promise<T>): Promise<T> {
  const session = requirePermission(await getSession(request), action);
  return runWithSession(session, async () => run(session, await contextFor(session, request)));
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

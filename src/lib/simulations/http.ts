/** Small helpers shared by the simulation route handlers. SERVER ONLY. */
import { ZodError } from 'zod';
import { currentSession, currentTenantId } from '@/lib/auth/tenantContext';
import { NoModelError, type Caller } from './service';
import { SimulationInputError, type SimulationIssue } from './types';

const NO_STORE = { 'Cache-Control': 'no-store' };

export const ok = (body: unknown, status = 200) => Response.json(body, { status, headers: NO_STORE });
export const bad = (error: string, status = 400, issues?: SimulationIssue[]) =>
  Response.json({ error, ...(issues ? { issues } : {}) }, { status, headers: NO_STORE });
export const notFound = (what = 'No such simulation') => bad(what, 404);

/** The signed-in person, bound to their tenant. Call inside a `guarded` handler. */
export function caller(): Caller {
  return { tenantId: currentTenantId(), name: currentSession().user.name };
}

export async function jsonBody(request: Request): Promise<unknown> {
  try {
    return await request.json();
  } catch {
    throw new ZodError([{ code: 'custom', message: 'The request body must be JSON', path: [], input: undefined }]);
  }
}

/** A schema error as the sentences the screen shows: next to the item it is about, when it is about one. */
function zodIssues(err: ZodError, body: unknown): SimulationIssue[] {
  const items = (body as { items?: unknown } | null)?.items;
  return err.issues.map((issue) => {
    const [head, index, ...rest] = issue.path;
    if (head === 'items' && typeof index === 'number' && Array.isArray(items)) {
      const id = (items[index] as { id?: unknown } | null)?.id;
      return { itemId: typeof id === 'string' ? id : null, field: rest.length > 0 ? rest.join('.') : null, message: issue.message };
    }
    return { itemId: null, field: issue.path.length > 0 ? issue.path.join('.') : null, message: issue.message };
  });
}

/**
 * 400 for a body or a configuration that does not hold (`{ error, issues }`),
 * 404 for a building without a behaviour model, else 500 (logged).
 * `body` is what was sent, so a schema error can name the item it is about.
 */
export function fail(err: unknown, body?: unknown): Response {
  if (err instanceof SimulationInputError) return bad(err.message, 400, err.issues);
  if (err instanceof ZodError) {
    const issues = zodIssues(err, body);
    return bad(`This simulation cannot be saved: ${issues.map((i) => i.message).join('; ')}`, 400, issues);
  }
  if (err instanceof NoModelError) return bad(err.message, 404);
  console.error('simulations: request failed:', err);
  return bad('Something went wrong — nothing was changed', 500);
}

/** Runs a handler's work and turns whatever it throws into the answer `fail` gives. */
export async function answer(work: () => Promise<Response> | Response): Promise<Response> {
  try {
    return await work();
  } catch (err) {
    return fail(err);
  }
}

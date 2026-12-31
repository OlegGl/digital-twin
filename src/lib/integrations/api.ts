/**
 * Plumbing shared by the `/api/integrations/**` route handlers. SERVER ONLY.
 * Every handler: `requirePermission(await getSession(request), 'integrations.manage')`,
 * tenant scope from the session, an audit event for every change.
 */
import { ZodError } from 'zod';
import { getSession, requirePermission, tenantScope, toErrorResponse, type Session, type TenantScope } from '@/lib/platform/server';

export const INTEGRATIONS_ACTION = 'integrations.manage' as const;

export async function integrationsAdmin(request: Request): Promise<{ session: Session; scope: TenantScope }> {
  const session = requirePermission(await getSession(request), INTEGRATIONS_ACTION);
  return { session, scope: tenantScope(session) };
}

export const noStore = { 'Cache-Control': 'no-store' } as const;

export function ok(body: unknown, status = 200): Response {
  return Response.json(body, { status, headers: noStore });
}

export async function readJson(request: Request): Promise<unknown> {
  try {
    return await request.json();
  } catch {
    return {};
  }
}

/** 401 / 403 / 404 / 409 from the platform and the registry, 400 for invalid input, 500 for anything else. */
export function fail(err: unknown, what: string): Response {
  if (err instanceof ZodError) {
    const issue = err.issues[0];
    const where = issue?.path.length ? `${issue.path.join('.')}: ` : '';
    return Response.json({ error: `${where}${issue?.message ?? 'Invalid input'}`, code: 'invalid-input' }, { status: 400, headers: noStore });
  }
  const known = toErrorResponse(err);
  if (known) return known;
  console.error(`${what} failed:`, err);
  return Response.json({ error: 'Something went wrong on the server' }, { status: 500, headers: noStore });
}

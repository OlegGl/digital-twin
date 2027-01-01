/**
 * `guarded(action, handler)` — the wrapper every API route handler is exported
 * through. SERVER ONLY.
 *
 *   export const POST = guarded('buildings.edit', async (request: Request) => { … });
 *
 * It resolves the session, answers 401 / 403 as JSON when the caller is not
 * signed in or lacks the permission, and runs the handler with the caller's
 * tenant as the current scope (./tenantContext.ts). Inside the handler,
 * `currentSession()` is the caller.
 *
 * The request gate (`src/proxy.ts`) already turns unauthenticated requests
 * away; this is the second check, and the one that knows about permissions.
 */
import { requirePermission, toErrorResponse, type Action } from '@/lib/platform';
import { getSession } from '@/lib/platform/getSession';
import { runWithSession } from './tenantContext';

export function guarded<Req extends Request, Rest extends unknown[], Res extends Response>(
  action: Action,
  handler: (request: Req, ...rest: Rest) => Promise<Res> | Res,
): (request: Req, ...rest: Rest) => Promise<Res | Response> {
  return async (request, ...rest) => {
    let session;
    try {
      session = requirePermission(await getSession(request), action);
    } catch (err) {
      const denied = toErrorResponse(err);
      if (denied) return denied;
      console.error('[auth] could not resolve the session:', err);
      return Response.json({ error: 'Sign-in is temporarily unavailable', code: 'auth-unavailable' }, { status: 503, headers: { 'Cache-Control': 'no-store' } });
    }
    return runWithSession(session, () => handler(request, ...rest));
  };
}

export { currentSession, currentSessionOrNull, currentTenantId, currentTenantScope, ownsBundledBuildings } from './tenantContext';

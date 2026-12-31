/**
 * Session contract and the permission check. Pure — no database, no framework.
 * Resolving a session from a request is `getSession` in `./getSession.ts`
 * (server only).
 */
import { z } from 'zod';
import { ActionSchema, RoleSchema, can, type Action } from './roles';

/** Name of the session cookie (holds an opaque random token; only its hash is stored). */
export const SESSION_COOKIE = 'dt_session';

export const SessionUserSchema = z.object({
  id: z.string().min(1),
  name: z.string().min(1),
  email: z.string(),
  role: RoleSchema,
});
export type SessionUser = z.infer<typeof SessionUserSchema>;

export const SessionSchema = z.object({
  /** The `sessions.id` of the stored session. */
  id: z.string().min(1),
  tenantId: z.string().min(1),
  tenantName: z.string().min(1),
  user: SessionUserSchema,
  /** ISO time after which the session is no longer valid. */
  expiresAt: z.string().datetime({ offset: true }),
  /** True for the built-in placeholder session used while there is no sign-in. */
  demo: z.boolean().default(false),
});
export type Session = z.infer<typeof SessionSchema>;

/** What `GET /api/session` returns and `useSession()` yields. */
export const SessionInfoSchema = z.object({
  session: SessionSchema.nullable(),
  /** The actions the signed-in user may perform (empty when signed out). */
  permissions: z.array(ActionSchema),
});
export type SessionInfo = z.infer<typeof SessionInfoSchema>;

/** An error that maps to an HTTP status; see `toErrorResponse`. */
export class PlatformError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly code: string,
  ) {
    super(message);
    this.name = 'PlatformError';
  }
}

export class NotSignedInError extends PlatformError {
  constructor() {
    super('Sign in to continue', 401, 'not-signed-in');
    this.name = 'NotSignedInError';
  }
}

export class PermissionDeniedError extends PlatformError {
  constructor(readonly action: Action) {
    super('You do not have permission to do this', 403, 'permission-denied');
    this.name = 'PermissionDeniedError';
  }
}

/**
 * The server-side gate every mutating route and every protected page calls.
 * Returns the session (narrowed to non-null) or throws `NotSignedInError` /
 * `PermissionDeniedError`.
 *
 *   const session = requirePermission(await getSession(request), 'incidents.manage');
 */
export function requirePermission(session: Session | null | undefined, action: Action): Session {
  if (!session) throw new NotSignedInError();
  if (!can(session.user.role, action)) throw new PermissionDeniedError(action);
  return session;
}

/** Like `requirePermission`, without throwing. */
export function hasPermission(session: Session | null | undefined, action: Action): boolean {
  return !!session && can(session.user.role, action);
}

/**
 * Turns a `PlatformError` (or any error carrying a numeric `status`, such as
 * `TenantMismatchError`) into a JSON `Response`; returns null for anything
 * else so the caller can handle it as a 500.
 *
 *   try { … } catch (err) { return toErrorResponse(err) ?? serverError(err); }
 */
export function toErrorResponse(err: unknown): Response | null {
  if (!(err instanceof Error)) return null;
  const status = (err as { status?: unknown }).status;
  if (typeof status !== 'number' || status < 400 || status > 499) return null;
  const code = (err as { code?: unknown }).code;
  return Response.json(
    { error: err.message, ...(typeof code === 'string' ? { code } : {}) },
    { status, headers: { 'Cache-Control': 'no-store' } },
  );
}

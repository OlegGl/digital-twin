/**
 * Resolving the caller's session. SERVER ONLY.
 *
 * ┌──────────────────────────────────────────────────────────────────────────┐
 * │ PLACEHOLDER — the one place to replace when sign-in is built (team A).   │
 * │ Today every request resolves to the built-in demo administrator of the   │
 * │ demo tenant, so the app behaves as it did before there were users.       │
 * │                                                                          │
 * │ The real version: read the `dt_session` cookie from `source`, hash the   │
 * │ token (sha-256), look it up in `sessions` (not revoked, not expired),    │
 * │ join `users` + `tenants`, return null when there is no valid session.    │
 * │ Passwords are hashed with node:crypto scrypt. A later single-sign-on     │
 * │ provider only adds another way to CREATE a row in `sessions`; this       │
 * │ function and its call sites do not change.                               │
 * └──────────────────────────────────────────────────────────────────────────┘
 */
import { ACTIONS, can } from './roles';
import { NotSignedInError, type Session, type SessionInfo } from './session';
import { DEMO_TENANT, DEMO_USER } from './tenant';

/**
 * Anything cookies can be read from: a `Request`/`NextRequest`, the store
 * returned by `await cookies()` from next/headers, or a `Headers` object.
 */
export type SessionSource =
  | Request
  | Headers
  | { get(name: string): { value: string } | string | null | undefined }
  | null
  | undefined;

/** Reads one cookie from any `SessionSource`. Exported for the real implementation. */
export function readCookie(source: SessionSource, name: string): string | null {
  if (!source) return null;
  // NextRequest: use its parsed cookie jar.
  const jar = (source as { cookies?: { get?(n: string): { value: string } | undefined } }).cookies;
  if (jar && typeof jar.get === 'function') return jar.get(name)?.value ?? null;
  const header =
    source instanceof Request ? source.headers.get('cookie') : source instanceof Headers ? source.get('cookie') : undefined;
  if (header !== undefined) {
    for (const part of (header ?? '').split(';')) {
      const eq = part.indexOf('=');
      if (eq > 0 && part.slice(0, eq).trim() === name) {
        const raw = part.slice(eq + 1).trim();
        try {
          return decodeURIComponent(raw);
        } catch {
          return raw;
        }
      }
    }
    return null;
  }
  const hit = (source as { get(n: string): { value: string } | string | null | undefined }).get(name);
  if (hit == null) return null;
  return typeof hit === 'string' ? hit : hit.value;
}

/** The placeholder session: demo administrator, demo tenant. */
export function demoSession(now: number = Date.now()): Session {
  return {
    id: 'session-demo',
    tenantId: DEMO_TENANT.id,
    tenantName: DEMO_TENANT.name,
    user: { id: DEMO_USER.id, name: DEMO_USER.name, email: DEMO_USER.email, role: DEMO_USER.role },
    expiresAt: new Date(now + 24 * 60 * 60 * 1000).toISOString(),
    demo: true,
  };
}

/**
 * The caller's session, or null when not signed in.
 *
 *   route handler:     const session = await getSession(request);
 *   server component:  const session = await getSession(await cookies());
 */
// eslint-disable-next-line @typescript-eslint/no-unused-vars -- the placeholder ignores its source; the real one reads the cookie
export async function getSession(source?: SessionSource): Promise<Session | null> {
  return demoSession();
}

/** The caller's session; throws `NotSignedInError` (401) when there is none. */
export async function requireSession(source?: SessionSource): Promise<Session> {
  const session = await getSession(source);
  if (!session) throw new NotSignedInError();
  return session;
}

/** The session plus the list of permitted actions — the body of `GET /api/session`. */
export function sessionInfo(session: Session | null): SessionInfo {
  return { session, permissions: session ? ACTIONS.filter((a) => can(session.user.role, a)) : [] };
}

/**
 * Identity: the auth service wired to Postgres and to the audit trail. SERVER ONLY.
 *
 *   import { auth } from '@/lib/auth';
 *   const session = await auth().resolveSession(token);
 *
 * Most code never imports this: it calls `getSession` / `requirePermission`
 * from `@/lib/platform/server` and, in a route, wraps the handler in `guarded`
 * (`@/lib/auth/route`).
 */
import { recordAudit } from '@/lib/platform/db';
import { pgAuthStore } from './pgStore';
import { createAuthService, type AuthService } from './service';
import type { AuthStore } from './store';

/** See `AuthServiceOptions.sessionCacheMs`: how long the request gate may reuse a session it has just checked. */
const SESSION_CACHE_MS = 5_000;

let override: AuthService | null = null;
let real: AuthService | null = null;

/** Whether the one-click demo personas may sign in (`AUTH_DEMO_SIGNIN=off` switches them off). */
export function demoSignInEnabled(): boolean {
  const flag = (process.env.AUTH_DEMO_SIGNIN ?? '').trim().toLowerCase();
  return !['off', '0', 'false', 'no'].includes(flag);
}

/**
 * Whether sign-in is enforced. It always is in production and whenever a
 * database is configured. Only a development or test process WITHOUT a
 * database (the unit tests; `next dev` with no `.env.local`) has nowhere to
 * keep users, and there `getSession` answers with the built-in demo
 * administrator, as the app did before it had sign-in.
 */
export function authEnforced(): boolean {
  return override !== null || !!process.env.DATABASE_URL || process.env.NODE_ENV === 'production';
}

/** The auth service: Postgres-backed, or the one installed by `useAuthStore` in a test. */
export function auth(): AuthService {
  if (override) return override;
  return (real ??= createAuthService({ store: pgAuthStore, audit: recordAudit, demoSignInEnabled, sessionCacheMs: SESSION_CACHE_MS }));
}

/** Tests: run identity on another store (see `./testing.ts`). Pass null to go back to Postgres. */
export function useAuthService(service: AuthService | null): void {
  override = service;
}

export type { AuthService, AuthStore };
export * from './service';
export * from './personas';
export { sessionCookie, clearedSessionCookie, requestContext } from './cookie';

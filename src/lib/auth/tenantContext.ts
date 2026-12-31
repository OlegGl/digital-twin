/**
 * The tenant (and session) a request is being served for, carried through the
 * call with AsyncLocalStorage so that the database helpers deep inside
 * (`dbQueries`, the alert registry, the series provider) can filter by tenant
 * without every function in between passing it along. SERVER ONLY.
 *
 * `guarded()` (./route.ts) sets it for a route handler. Outside of one — a
 * script, a unit test — the scope is the demo tenant, which owns every row
 * that existed before tenants did and the bundled buildings. So a caller that
 * forgets to set a scope can only ever see the public demo's data, never
 * another organisation's.
 */
import { AsyncLocalStorage } from 'node:async_hooks';
import { DEMO_TENANT_ID, NotSignedInError, tenantScope, type Session, type TenantScope } from '@/lib/platform';

interface Context {
  tenantId: string;
  session: Session | null;
}

const storage = new AsyncLocalStorage<Context>();

/** Runs `fn` with `session`'s tenant as the current scope. */
export function runWithSession<T>(session: Session, fn: () => T): T {
  return storage.run({ tenantId: session.tenantId, session }, fn);
}

/** Runs `fn` scoped to a tenant without a user (a scheduled job, a script, a test). */
export function runWithTenant<T>(tenantId: string, fn: () => T): T {
  return storage.run({ tenantId, session: null }, fn);
}

/** The tenant every query in the current call must be filtered by. */
export function currentTenantId(): string {
  return storage.getStore()?.tenantId ?? DEMO_TENANT_ID;
}

export function currentTenantScope(): TenantScope {
  return tenantScope({ tenantId: currentTenantId() });
}

/** The session of the request being served, or null outside of a guarded handler. */
export function currentSessionOrNull(): Session | null {
  return storage.getStore()?.session ?? null;
}

/** The session of the request being served. Throws `NotSignedInError` outside of a guarded handler. */
export function currentSession(): Session {
  const session = currentSessionOrNull();
  if (!session) throw new NotSignedInError();
  return session;
}

/** Whether the current scope may see the bundled demo buildings (they belong to the demo tenant). */
export function ownsBundledBuildings(scope: { tenantId: string } = { tenantId: currentTenantId() }): boolean {
  return scope.tenantId === DEMO_TENANT_ID;
}

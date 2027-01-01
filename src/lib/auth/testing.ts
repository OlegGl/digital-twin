/**
 * Test support: identity on an in-memory store, and a signed-in request for any
 * role — no database. For unit tests (vitest) only; nothing in the app imports this.
 *
 *   import { installTestAuth } from '@/lib/auth/testing';
 *
 *   const t = installTestAuth();                       // in beforeEach
 *   afterEach(() => t.uninstall());
 *
 *   const res = await POST(new NextRequest(url, { method: 'POST', headers: await t.headersFor('technician'), body }));
 *   expect(res.status).toBe(403);
 *
 * Without `installTestAuth()` a unit test has no database and therefore no
 * sign-in: `getSession()` is the built-in demo administrator.
 */
import { DEMO_TENANT_ID, SESSION_COOKIE, type AuditEvent, type NewAuditEvent, type Role, type Session } from '@/lib/platform';
import { buildAuditEvent } from '@/lib/platform/audit';
import { useAuthService } from './index';
import { createMemoryAuthStore, type MemoryAuthStore } from './memoryStore';
import { DEMO_PERSONAS } from './personas';
import { createAuthService, type AuthService } from './service';

export interface TestAuth {
  service: AuthService;
  store: MemoryAuthStore;
  /** Every audit event the auth service recorded. */
  audit: AuditEvent[];
  /** Moves the service's clock (ms). */
  advance(ms: number): void;
  now(): number;
  /** A user with the given role (created on first use; the demo personas for admin / manager / technician in the demo tenant). */
  userFor(role: Role, tenantId?: string): Promise<{ id: string; email: string }>;
  /** Signs that user in: the cookie token and the session. */
  signInAs(role: Role, tenantId?: string): Promise<{ token: string; session: Session }>;
  /** `Cookie` header value carrying a fresh session for the role. */
  cookieFor(role: Role, tenantId?: string): Promise<string>;
  /** Request headers (JSON content type + session cookie) for the role. */
  headersFor(role: Role, tenantId?: string): Promise<Record<string, string>>;
  uninstall(): void;
}

/** Cheap scrypt parameters: the tests check the logic, not the cost. */
export const TEST_SCRYPT = { N: 1 << 10, r: 8, p: 1 };

export function installTestAuth(options: { startAt?: number; demoSignInEnabled?: () => boolean } = {}): TestAuth {
  let clock = options.startAt ?? Date.parse('2026-06-01T12:00:00.000Z');
  const store = createMemoryAuthStore(new Date(clock).toISOString());
  const audit: AuditEvent[] = [];
  const service = createAuthService({
    store,
    now: () => clock,
    scrypt: TEST_SCRYPT,
    demoSignInEnabled: options.demoSignInEnabled,
    audit: async (input: NewAuditEvent) => {
      const event = buildAuditEvent(input, clock);
      audit.push(event);
      return event;
    },
  });
  // eslint-disable-next-line react-hooks/rules-of-hooks -- not a React hook
  useAuthService(service);

  async function userFor(role: Role, tenantId: string = DEMO_TENANT_ID) {
    const persona = tenantId === DEMO_TENANT_ID ? DEMO_PERSONAS.find((p) => p.role === role) : undefined;
    if (persona) return { id: persona.userId, email: persona.email };
    const email = `${role}@${tenantId}.example.invalid`;
    const existing = await store.findUserByEmail(email);
    if (existing) return { id: existing.id, email };
    if (!store.tenants.has(tenantId)) store.addTenant(tenantId, `Tenant ${tenantId}`);
    const created = await store.insertUser({ id: `user-${tenantId}-${role}`, tenantId, email, name: `Test ${role}`, role, status: 'active', passwordHash: null });
    return { id: created.id, email };
  }
  async function signInAs(role: Role, tenantId?: string) {
    const user = await userFor(role, tenantId);
    return service.startSessionForUser(user.id);
  }
  const cookieFor = async (role: Role, tenantId?: string) => `${SESSION_COOKIE}=${(await signInAs(role, tenantId)).token}`;

  return {
    service,
    store,
    audit,
    advance: (ms) => void (clock += ms),
    now: () => clock,
    userFor,
    signInAs,
    cookieFor,
    headersFor: async (role, tenantId) => ({ 'Content-Type': 'application/json', cookie: await cookieFor(role, tenantId) }),
    // eslint-disable-next-line react-hooks/rules-of-hooks -- not a React hook
    uninstall: () => useAuthService(null),
  };
}

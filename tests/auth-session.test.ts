/**
 * Sign-in and the session lifecycle (create / refresh / expire / revoke), rate
 * limiting, the demo personas, user administration and the audit records they
 * leave — on the in-memory store, no database (src/lib/auth/service.ts).
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  DEMO_PERSONAS,
  LOGIN_WINDOW_MS,
  MAX_FAILURES_PER_EMAIL,
  MAX_DEMO_SIGNINS_PER_IP,
  MAX_FAILURES_PER_IP,
  SESSION_ABSOLUTE_MS,
  SESSION_IDLE_MS,
  SESSION_REFRESH_AFTER_MS,
  SYSTEM_AUDIT_TENANT_ID,
  authEnforced,
  createAuthService,
} from '@/lib/auth';
import { createMemoryAuthStore } from '@/lib/auth/memoryStore';
import { installTestAuth, TEST_SCRYPT, type TestAuth } from '@/lib/auth/testing';
import { hashSessionToken } from '@/lib/auth/tokens';
import { DEMO_TENANT_ID, PERMISSIONS, ROLES, SESSION_COOKIE, SessionSchema, can } from '@/lib/platform';
import { getSession, requireSession, sessionInfo } from '@/lib/platform/getSession';

const MIN = 60_000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;

let t: TestAuth;
let admin: Awaited<ReturnType<TestAuth['signInAs']>>['session'];

beforeEach(async () => {
  t = installTestAuth();
  admin = (await t.signInAs('admin')).session;
});
afterEach(() => t.uninstall());

/** Creates a user through the admin API and returns the temporary password. */
async function createUser(email: string, role: (typeof ROLES)[number] = 'operator', name = 'Pat Operator') {
  const { user, temporaryPassword } = await t.service.createUser(admin, { email, name, role });
  return { user, password: temporaryPassword };
}

describe('sign-in with email and password', () => {
  it('creates a session whose token is stored only as a hash', async () => {
    const { user, password } = await createUser('pat@example.com');
    const { token, session } = await t.service.signIn('pat@example.com', password, { ip: '203.0.113.7', userAgent: 'vitest' });
    expect(SessionSchema.parse(session)).toMatchObject({ tenantId: DEMO_TENANT_ID, user: { id: user.id, role: 'operator', email: 'pat@example.com' }, demo: false });
    const rows = [...t.store.sessions.values()].filter((s) => s.userId === user.id);
    expect(rows).toHaveLength(1);
    expect(rows[0].tokenHash).toBe(hashSessionToken(token));
    expect(JSON.stringify(rows[0])).not.toContain(token);
    expect(rows[0]).toMatchObject({ ip: '203.0.113.7', userAgent: 'vitest', revokedAt: null });
    expect(Date.parse(rows[0].expiresAt) - t.now()).toBe(SESSION_IDLE_MS);
  });

  it('the email is not case sensitive; the password is', async () => {
    const { password } = await createUser('Pat@Example.com');
    await expect(t.service.signIn('  PAT@example.COM ', password)).resolves.toBeTruthy();
    await expect(t.service.signIn('pat@example.com', password.toUpperCase())).rejects.toMatchObject({ status: 401 });
  });

  it('answers every wrong combination the same way', async () => {
    const { password } = await createUser('pat@example.com');
    const cases: Array<[unknown, unknown]> = [
      ['pat@example.com', 'not the password'],
      ['nobody@example.com', password],
      ['', ''],
      [undefined, undefined],
      ['pat@example.com', 12345],
      // a demo persona has no password at all
      [DEMO_PERSONAS[0].email, ''],
      [DEMO_PERSONAS[0].email, 'anything at all'],
    ];
    for (const [email, pw] of cases) {
      await expect(t.service.signIn(email, pw), String(email)).rejects.toMatchObject({
        status: 401,
        code: 'invalid-credentials',
        message: 'The email or password is not correct',
      });
    }
  });

  it('a new user is "invited" until the first sign-in, then "active"', async () => {
    const { user, password } = await createUser('pat@example.com');
    expect(user.status).toBe('invited');
    await t.service.signIn('pat@example.com', password);
    expect(t.store.users.get(user.id)).toMatchObject({ status: 'active', lastLoginAt: new Date(t.now()).toISOString() });
  });

  it('a disabled user cannot sign in, and their sessions stop working at once', async () => {
    const { user, password } = await createUser('pat@example.com');
    const { token } = await t.service.signIn('pat@example.com', password);
    expect(await t.service.resolveSession(token)).not.toBeNull();
    await t.service.updateUser(admin, user.id, { status: 'disabled' });
    expect(await t.service.resolveSession(token)).toBeNull();
    await expect(t.service.signIn('pat@example.com', password)).rejects.toMatchObject({ status: 401 });
    await t.service.updateUser(admin, user.id, { status: 'active' });
    await expect(t.service.signIn('pat@example.com', password)).resolves.toBeTruthy();
  });

  it('upgrades a hash made with weaker parameters at the next sign-in', async () => {
    const store = createMemoryAuthStore();
    const weak = createAuthService({ store, scrypt: { N: 1 << 9, r: 8, p: 1 } });
    const boss = await weak.startSessionForUser(DEMO_PERSONAS[0].userId);
    const { user, temporaryPassword } = await weak.createUser(boss.session, { email: 'old@example.com', name: 'Old Hash', role: 'viewer' });
    const before = store.users.get(user.id)!.passwordHash!;
    expect(before.startsWith('scrypt$512$')).toBe(true);
    const stronger = createAuthService({ store, scrypt: TEST_SCRYPT });
    await stronger.signIn('old@example.com', temporaryPassword);
    const after = store.users.get(user.id)!.passwordHash!;
    expect(after.startsWith('scrypt$1024$')).toBe(true);
    await expect(stronger.signIn('old@example.com', temporaryPassword)).resolves.toBeTruthy();
  });
});

describe('rate limiting of sign-in attempts', () => {
  it(`blocks an email after ${MAX_FAILURES_PER_EMAIL} failures, even with the right password, until the window passes`, async () => {
    const { password } = await createUser('pat@example.com');
    for (let i = 0; i < MAX_FAILURES_PER_EMAIL; i++) {
      await expect(t.service.signIn('pat@example.com', 'wrong password')).rejects.toMatchObject({ status: 401 });
    }
    await expect(t.service.signIn('pat@example.com', password)).rejects.toMatchObject({ status: 429, code: 'rate-limited', retryAfterSeconds: LOGIN_WINDOW_MS / 1000 });
    // another account is not affected
    const other = await createUser('sam@example.com', 'viewer', 'Sam Viewer');
    await expect(t.service.signIn('sam@example.com', other.password)).resolves.toBeTruthy();
    t.advance(LOGIN_WINDOW_MS + 1000);
    await expect(t.service.signIn('pat@example.com', password)).resolves.toBeTruthy();
  });

  it('a successful sign-in clears the count for that email', async () => {
    const { password } = await createUser('pat@example.com');
    for (let i = 0; i < MAX_FAILURES_PER_EMAIL - 1; i++) await expect(t.service.signIn('pat@example.com', 'wrong password')).rejects.toMatchObject({ status: 401 });
    await t.service.signIn('pat@example.com', password);
    for (let i = 0; i < MAX_FAILURES_PER_EMAIL - 1; i++) await expect(t.service.signIn('pat@example.com', 'wrong password')).rejects.toMatchObject({ status: 401 });
    await expect(t.service.signIn('pat@example.com', password)).resolves.toBeTruthy();
  });

  it(`blocks a client address after ${MAX_FAILURES_PER_IP} failures across different emails`, async () => {
    const { password } = await createUser('pat@example.com');
    for (let i = 0; i < MAX_FAILURES_PER_IP; i++) {
      await expect(t.service.signIn(`guess${i}@example.com`, 'wrong password', { ip: '198.51.100.9' })).rejects.toMatchObject({ status: 401 });
    }
    await expect(t.service.signIn('pat@example.com', password, { ip: '198.51.100.9' })).rejects.toMatchObject({ status: 429 });
    await expect(t.service.signIn('pat@example.com', password, { ip: '198.51.100.10' })).resolves.toBeTruthy();
  });
});

describe('session lifecycle', () => {
  it('resolves to the user, tenant and role; unknown or malformed tokens resolve to nothing', async () => {
    const { token, session } = await t.signInAs('manager');
    expect(await t.service.resolveSession(token)).toEqual(session);
    expect(session).toMatchObject({ tenantId: DEMO_TENANT_ID, tenantName: 'Demo', user: { role: 'manager' }, demo: true });
    for (const bad of [undefined, null, '', 'nope', `${token}x`, token.slice(0, -1), token.replace(/.$/, (c) => (c === 'A' ? 'B' : 'A'))]) {
      expect(await t.service.resolveSession(bad), String(bad)).toBeNull();
    }
  });

  it('expires after the idle period when it is not used', async () => {
    const { token } = await t.signInAs('technician');
    t.advance(SESSION_IDLE_MS - 1000);
    // (this look-up is a use, so do the check on a second, untouched session)
    const idle = await t.signInAs('technician');
    expect(await t.service.resolveSession(token)).not.toBeNull();
    t.advance(SESSION_IDLE_MS + 1000);
    expect(await t.service.resolveSession(idle.token)).toBeNull();
  });

  it('sliding refresh: use extends the expiry, written at most once per refresh interval', async () => {
    const { token, session } = await t.signInAs('technician');
    const row = () => t.store.sessions.get(session.id)!;
    const first = row().expiresAt;

    t.advance(SESSION_REFRESH_AFTER_MS - 1000);
    await t.service.resolveSession(token);
    expect(row().expiresAt).toBe(first); // too soon: nothing written

    t.advance(2000);
    const refreshed = await t.service.resolveSession(token);
    expect(Date.parse(row().expiresAt)).toBe(t.now() + SESSION_IDLE_MS);
    expect(refreshed?.expiresAt).toBe(row().expiresAt);
    expect(row().lastSeenAt).toBe(new Date(t.now()).toISOString());

    // used every 12 hours, it stays alive well past the idle period
    for (let i = 0; i < 6; i++) {
      t.advance(12 * HOUR);
      expect(await t.service.resolveSession(token), `after ${(i + 1) * 12} h`).not.toBeNull();
    }
  });

  it('never outlives the absolute limit, however much it is used', async () => {
    const { token, session } = await t.signInAs('admin');
    const created = Date.parse(t.store.sessions.get(session.id)!.createdAt);
    let alive = true;
    for (let step = 0; step < 80 && alive; step++) {
      t.advance(12 * HOUR);
      alive = (await t.service.resolveSession(token)) !== null;
      if (alive) expect(Date.parse(t.store.sessions.get(session.id)!.expiresAt)).toBeLessThanOrEqual(created + SESSION_ABSOLUTE_MS);
    }
    expect(alive).toBe(false);
    expect(t.now() - created).toBeGreaterThanOrEqual(SESSION_ABSOLUTE_MS);
    expect(t.now() - created).toBeLessThan(SESSION_ABSOLUTE_MS + DAY);
  });

  it('sign-out revokes the session in the store; the token is dead from then on', async () => {
    const { token, session } = await t.signInAs('manager');
    const other = await t.signInAs('manager');
    expect(await t.service.signOut(token)).toBe(true);
    expect(t.store.sessions.get(session.id)!.revokedAt).toBe(new Date(t.now()).toISOString());
    expect(await t.service.resolveSession(token)).toBeNull();
    expect(await t.service.signOut(token)).toBe(false); // already ended
    expect(await t.service.signOut('junk')).toBe(false);
    expect(await t.service.resolveSession(other.token)).not.toBeNull(); // another device is untouched
  });

  it('an administrator can sign a user out everywhere', async () => {
    const { user, password } = await createUser('pat@example.com');
    const a = await t.service.signIn('pat@example.com', password);
    const b = await t.service.signIn('pat@example.com', password);
    expect(await t.service.revokeSessions(admin, user.id)).toBe(2);
    expect(await t.service.resolveSession(a.token)).toBeNull();
    expect(await t.service.resolveSession(b.token)).toBeNull();
  });

  it('a role change takes effect on the existing session', async () => {
    const { user, password } = await createUser('pat@example.com', 'viewer');
    const { token } = await t.service.signIn('pat@example.com', password);
    expect((await t.service.resolveSession(token))?.user.role).toBe('viewer');
    await t.service.updateUser(admin, user.id, { role: 'operator' });
    expect((await t.service.resolveSession(token))?.user.role).toBe('operator');
  });

  it("the gate's short per-instance cache: dropped on sign-out and on disabling; the handler's check never uses it", async () => {
    const store = createMemoryAuthStore();
    let clock = Date.parse('2026-06-01T00:00:00Z');
    const cached = createAuthService({ store, now: () => clock, scrypt: TEST_SCRYPT, sessionCacheMs: 5000 });
    const gate = (token: string) => cached.resolveSession(token, { allowCached: true });
    const boss = await cached.startSessionForUser(DEMO_PERSONAS[0].userId);
    const { user, temporaryPassword } = await cached.createUser(boss.session, { email: 'c@example.com', name: 'Cached', role: 'viewer' });
    const one = await cached.signIn('c@example.com', temporaryPassword);
    expect(await gate(one.token)).not.toBeNull();
    await cached.signOut(one.token);
    expect(await gate(one.token)).toBeNull();

    const two = await cached.signIn('c@example.com', temporaryPassword);
    expect(await gate(two.token)).not.toBeNull();
    await cached.updateUser(boss.session, user.id, { status: 'disabled' });
    expect(await gate(two.token)).toBeNull();

    // A revocation made elsewhere (another server instance): the handler's check sees it at once,
    // the gate within the cache time.
    const three = await cached.startSessionForUser(DEMO_PERSONAS[1].userId);
    expect(await gate(three.token)).not.toBeNull();
    await store.revokeUserSessions(DEMO_PERSONAS[1].userId, new Date(clock).toISOString());
    expect(await cached.resolveSession(three.token)).toBeNull();
    expect(await gate(three.token)).not.toBeNull();
    clock += 5001;
    expect(await gate(three.token)).toBeNull();
  });
});

describe('getSession (the platform entry point)', () => {
  it('reads the dt_session cookie from a request, a Headers object or a cookie store', async () => {
    const { token, session } = await t.signInAs('technician');
    expect(authEnforced()).toBe(true);
    const cookie = `other=1; ${SESSION_COOKIE}=${token}`;
    expect(await getSession(new Request('http://x/', { headers: { cookie } }))).toEqual(session);
    expect(await getSession(new Headers({ cookie }))).toEqual(session);
    expect(await getSession({ get: (name: string) => (name === SESSION_COOKIE ? { value: token } : undefined) })).toEqual(session);
    expect(sessionInfo(session).permissions).toEqual(PERMISSIONS.technician);
  });

  it('is null when not signed in — no cookie, a junk cookie, a revoked session', async () => {
    const { token } = await t.signInAs('technician');
    expect(await getSession()).toBeNull();
    expect(await getSession(new Request('http://x/'))).toBeNull();
    expect(await getSession(new Request('http://x/', { headers: { cookie: `${SESSION_COOKIE}=junk` } }))).toBeNull();
    await t.service.signOut(token);
    expect(await getSession(new Request('http://x/', { headers: { cookie: `${SESSION_COOKIE}=${token}` } }))).toBeNull();
    await expect(requireSession(new Request('http://x/'))).rejects.toMatchObject({ status: 401 });
  });

  it('without a database and outside production (plain unit tests) there is no sign-in: the built-in demo administrator', async () => {
    t.uninstall();
    expect(process.env.DATABASE_URL).toBeUndefined();
    expect(authEnforced()).toBe(false);
    expect(await getSession()).toMatchObject({ demo: true, tenantId: DEMO_TENANT_ID, user: { role: 'admin' } });
  });

  it('production always enforces sign-in, database or not', () => {
    t.uninstall();
    const before = process.env.NODE_ENV;
    try {
      (process.env as Record<string, string>).NODE_ENV = 'production';
      expect(authEnforced()).toBe(true);
    } finally {
      (process.env as Record<string, string | undefined>).NODE_ENV = before;
    }
  });
});

describe('demo personas', () => {
  it('are exactly Admin, Property manager and Technician, in the demo tenant, without passwords', () => {
    expect(DEMO_PERSONAS.map((p) => [p.key, p.role, p.label])).toEqual([
      ['admin', 'admin', 'Admin'],
      ['manager', 'manager', 'Property manager'],
      ['technician', 'technician', 'Technician'],
    ]);
    for (const p of DEMO_PERSONAS) {
      expect(t.store.users.get(p.userId)).toMatchObject({ tenantId: DEMO_TENANT_ID, role: p.role, status: 'active', passwordHash: null });
      expect(p.description.length).toBeGreaterThan(20);
    }
  });

  it('one-click sign-in works for each of them and gives that role its permissions', async () => {
    for (const p of DEMO_PERSONAS) {
      const { token, session } = await t.service.demoSignIn(p.key);
      expect(session).toMatchObject({ demo: true, tenantId: DEMO_TENANT_ID, user: { id: p.userId, role: p.role } });
      expect(await t.service.resolveSession(token)).toEqual(session);
    }
    expect(can('technician', 'buildings.edit')).toBe(false);
    expect(can('manager', 'users.manage')).toBe(false);
  });

  it('works for nobody else', async () => {
    const { user } = await createUser('pat@example.com', 'admin');
    for (const key of [user.id, 'pat@example.com', 'operator', 'owner', 'viewer', '', undefined, null, { key: 'admin' }, 'ADMIN']) {
      await expect(t.service.demoSignIn(key), String(key)).rejects.toMatchObject({ code: 'unknown-persona' });
    }
  });

  it('refuses a persona row that is no longer the seeded one (another tenant, role, a password, disabled)', async () => {
    const technician = DEMO_PERSONAS[2];
    const row = t.store.users.get(technician.userId)!;
    const tampered = [{ role: 'admin' as const }, { tenantId: 'tenant-other' }, { passwordHash: 'scrypt$x' }, { status: 'disabled' as const }];
    for (const change of tampered) {
      t.store.users.set(technician.userId, { ...row, ...change });
      await expect(t.service.demoSignIn('technician'), JSON.stringify(change)).rejects.toMatchObject({ status: 404 });
    }
    t.store.users.set(technician.userId, row);
    await expect(t.service.demoSignIn('technician')).resolves.toBeTruthy();
  });

  it('is rate limited per client address (every click creates a session)', async () => {
    for (let i = 0; i < MAX_DEMO_SIGNINS_PER_IP; i++) await t.service.demoSignIn('technician', { ip: '198.51.100.77' });
    await expect(t.service.demoSignIn('technician', { ip: '198.51.100.77' })).rejects.toMatchObject({ status: 429 });
    await expect(t.service.demoSignIn('technician', { ip: '198.51.100.78' })).resolves.toBeTruthy();
    t.advance(LOGIN_WINDOW_MS + 1000);
    await expect(t.service.demoSignIn('technician', { ip: '198.51.100.77' })).resolves.toBeTruthy();
  });

  it('can be switched off', async () => {
    t.uninstall();
    t = installTestAuth({ demoSignInEnabled: () => false });
    await expect(t.service.demoSignIn('admin')).rejects.toMatchObject({ status: 404, code: 'demo-disabled' });
  });

  it('cannot be edited, disabled or given a password from the Users page', async () => {
    for (const p of DEMO_PERSONAS.slice(1)) {
      await expect(t.service.updateUser(admin, p.userId, { role: 'admin' })).rejects.toMatchObject({ status: 409, code: 'built-in' });
      await expect(t.service.updateUser(admin, p.userId, { status: 'disabled' })).rejects.toMatchObject({ status: 409 });
      await expect(t.service.resetPassword(admin, p.userId)).rejects.toMatchObject({ status: 409 });
      // shared by every visitor of the public demo: one visitor cannot sign the others out
      const visitor = await t.service.demoSignIn(p.key);
      await expect(t.service.revokeSessions(admin, p.userId)).rejects.toMatchObject({ status: 409 });
      expect(await t.service.resolveSession(visitor.token)).not.toBeNull();
      expect(t.store.users.get(p.userId)).toMatchObject({ role: p.role, status: 'active', passwordHash: null });
    }
    await expect(t.service.changeOwnPassword(admin, '', 'a new password 123')).rejects.toMatchObject({ status: 409 });
  });
});

describe('user administration', () => {
  it('lists the users of the organisation without any password material', async () => {
    await createUser('pat@example.com');
    const users = await t.service.listUsers(admin);
    expect(users.map((u) => u.email).sort()).toEqual([...DEMO_PERSONAS.map((p) => p.email), 'pat@example.com'].sort());
    expect(JSON.stringify(users)).not.toMatch(/scrypt|passwordHash|password_hash/);
    expect(users.find((u) => u.email === 'pat@example.com')).toMatchObject({ role: 'operator', status: 'invited', builtIn: false, hasPassword: true });
    expect(users.find((u) => u.id === admin.user.id)).toMatchObject({ builtIn: true, hasPassword: false, activeSessions: 1 });
  });

  it('every role can be created', async () => {
    for (const role of ROLES) {
      const { user } = await createUser(`${role}@example.com`, role, `A ${role}`);
      expect(user.role).toBe(role);
    }
  });

  it('validates the input and refuses a duplicate email', async () => {
    await createUser('pat@example.com');
    await expect(t.service.createUser(admin, { email: 'PAT@example.com', name: 'Again', role: 'viewer' })).rejects.toMatchObject({ status: 409, code: 'email-taken' });
    await expect(t.service.createUser(admin, { email: 'not-an-email', name: 'X', role: 'viewer' })).rejects.toMatchObject({ status: 400 });
    await expect(t.service.createUser(admin, { email: 'a@example.com', name: '', role: 'viewer' })).rejects.toMatchObject({ status: 400 });
    await expect(t.service.createUser(admin, { email: 'a@example.com', name: 'X', role: 'superuser' })).rejects.toMatchObject({ status: 400 });
    await expect(t.service.createUser(admin, { email: 'a@example.com', name: 'X', role: 'viewer', password: 'short' })).rejects.toMatchObject({ status: 400 });
  });

  it('reset password: a new temporary password, the old one stops working, sessions end', async () => {
    const { user, password } = await createUser('pat@example.com');
    const { token } = await t.service.signIn('pat@example.com', password);
    const reset = await t.service.resetPassword(admin, user.id);
    expect(reset.temporaryPassword).not.toBe(password);
    expect(await t.service.resolveSession(token)).toBeNull();
    await expect(t.service.signIn('pat@example.com', password)).rejects.toMatchObject({ status: 401 });
    await expect(t.service.signIn('pat@example.com', reset.temporaryPassword)).resolves.toBeTruthy();
  });

  it('a user changes their own password; their other sessions end, this one stays', async () => {
    const { password } = await createUser('pat@example.com');
    const here = await t.service.signIn('pat@example.com', password);
    const elsewhere = await t.service.signIn('pat@example.com', password);
    await expect(t.service.changeOwnPassword(here.session, 'wrong current', 'brand new password')).rejects.toMatchObject({ status: 400, code: 'wrong-password' });
    await expect(t.service.changeOwnPassword(here.session, password, 'short')).rejects.toMatchObject({ status: 400 });
    await t.service.changeOwnPassword(here.session, password, 'brand new password');
    expect(await t.service.resolveSession(here.token)).not.toBeNull();
    expect(await t.service.resolveSession(elsewhere.token)).toBeNull();
    await expect(t.service.signIn('pat@example.com', 'brand new password')).resolves.toBeTruthy();
  });

  it('nobody can change their own role or disable themselves', async () => {
    const { user, password } = await createUser('boss@example.com', 'admin', 'Second Admin');
    const boss = (await t.service.signIn('boss@example.com', password)).session;
    await expect(t.service.updateUser(boss, user.id, { role: 'viewer' })).rejects.toMatchObject({ status: 409, code: 'self-change' });
    await expect(t.service.updateUser(boss, user.id, { status: 'disabled' })).rejects.toMatchObject({ status: 409 });
    await expect(t.service.updateUser(boss, user.id, { name: 'Renamed Admin' })).resolves.toMatchObject({ name: 'Renamed Admin' });
  });

  it("another organisation's user is 'not found' for every operation", async () => {
    const outsider = await t.userFor('viewer', 'tenant-acme');
    const acmeAdmin = (await t.signInAs('admin', 'tenant-acme')).session;
    for (const run of [
      () => t.service.updateUser(admin, outsider.id, { role: 'admin' }),
      () => t.service.resetPassword(admin, outsider.id),
      () => t.service.revokeSessions(admin, outsider.id),
      () => t.service.revokeSessions(acmeAdmin, DEMO_PERSONAS[2].userId),
      () => t.service.updateUser(acmeAdmin, DEMO_PERSONAS[1].userId, { status: 'disabled' }),
    ]) {
      await expect(run()).rejects.toMatchObject({ status: 404, code: 'not-found' });
    }
    expect((await t.service.listUsers(admin)).some((u) => u.id === outsider.id)).toBe(false);
    expect((await t.service.listUsers(acmeAdmin)).map((u) => u.tenantId)).toEqual(['tenant-acme', 'tenant-acme']);
    // a user created by the other organisation's administrator lands in that organisation
    const made = await t.service.createUser(acmeAdmin, { email: 'new@acme.example', name: 'New', role: 'manager' });
    expect(made.user.tenantId).toBe('tenant-acme');
  });
});

describe('audit records', () => {
  const actions = () => t.audit.map((e) => e.action);
  const last = () => t.audit[t.audit.length - 1];

  it('sign-in, failed sign-in and sign-out', async () => {
    const { user, password } = await createUser('pat@example.com');
    t.audit.length = 0;
    await expect(t.service.signIn('pat@example.com', 'wrong password', { ip: '203.0.113.7' })).rejects.toBeTruthy();
    expect(last()).toMatchObject({
      action: 'session.login_failed', tenantId: DEMO_TENANT_ID, targetType: 'user', targetId: user.id,
      actorUserId: null, ip: '203.0.113.7', detail: { email: 'pat@example.com', reason: 'wrong-password' },
    });
    const { token } = await t.service.signIn('pat@example.com', password, { ip: '203.0.113.7' });
    expect(last()).toMatchObject({ action: 'session.login', actorUserId: user.id, actorLabel: 'Pat Operator', actorRole: 'operator', detail: { method: 'password' }, ip: '203.0.113.7' });
    await t.service.signOut(token, { ip: '203.0.113.7' });
    expect(last()).toMatchObject({ action: 'session.logout', actorUserId: user.id, targetId: user.id });
    expect(actions()).toEqual(['session.login_failed', 'session.login', 'session.logout']);
    expect(JSON.stringify(t.audit)).not.toContain(password);
    expect(JSON.stringify(t.audit)).not.toContain(token);
  });

  it('a failed sign-in on an address nobody has goes to the system log, not to an organisation', async () => {
    t.audit.length = 0;
    await expect(t.service.signIn('stranger@example.org', 'whatever password')).rejects.toBeTruthy();
    expect(last()).toMatchObject({ action: 'session.login_failed', tenantId: SYSTEM_AUDIT_TENANT_ID, actorLabel: 'unknown', detail: { reason: 'unknown-user' } });
  });

  it('demo sign-in records which persona', async () => {
    t.audit.length = 0;
    await t.service.demoSignIn('technician');
    expect(last()).toMatchObject({ action: 'session.login', actorRole: 'technician', detail: { method: 'demo', persona: 'technician' } });
  });

  it('user changes: create, role change, disable, enable, password reset, sign out everywhere', async () => {
    t.audit.length = 0;
    const { user } = await createUser('pat@example.com', 'viewer');
    expect(last()).toMatchObject({ action: 'user.create', actorUserId: admin.user.id, targetType: 'user', targetId: user.id, detail: { email: 'pat@example.com', role: 'viewer' } });
    await t.service.updateUser(admin, user.id, { role: 'manager' });
    expect(last()).toMatchObject({ action: 'user.role_change', targetId: user.id, detail: { from: 'viewer', to: 'manager' } });
    await t.service.updateUser(admin, user.id, { status: 'disabled' });
    expect(last()).toMatchObject({ action: 'user.disable', targetId: user.id });
    await t.service.updateUser(admin, user.id, { status: 'active' });
    expect(last()).toMatchObject({ action: 'user.enable', targetId: user.id });
    const reset = await t.service.resetPassword(admin, user.id);
    expect(last()).toMatchObject({ action: 'user.password_reset', targetId: user.id });
    await t.service.revokeSessions(admin, user.id);
    expect(last()).toMatchObject({ action: 'user.sessions_revoke', targetId: user.id });
    expect(actions()).toEqual(['user.create', 'user.role_change', 'user.disable', 'user.enable', 'user.password_reset', 'user.sessions_revoke']);
    // an unchanged value writes nothing
    await t.service.updateUser(admin, user.id, { role: 'manager', status: 'active' });
    expect(t.audit).toHaveLength(6);
    expect(JSON.stringify(t.audit)).not.toContain(reset.temporaryPassword);
    expect(JSON.stringify(t.audit)).not.toMatch(/scrypt/);
  });

  it('simulator start and stop, once each', async () => {
    t.audit.length = 0;
    const run = { runId: 'abc-1', scenarioId: 'water-leak', buildingId: '2200-westlake', startedBy: null, endedAt: null };
    expect(await t.service.registerSimulation(admin, [run])).toEqual({ started: ['abc-1'], stopped: [] });
    expect(await t.service.registerSimulation(admin, [run])).toEqual({ started: [], stopped: [] });
    expect(await t.service.registerSimulation(admin, [{ ...run, endedAt: '2026-06-01T13:00:00.000Z' }])).toEqual({ started: [], stopped: ['abc-1'] });
    expect(await t.service.registerSimulation(admin, [{ ...run, endedAt: '2026-06-01T13:00:00.000Z' }])).toEqual({ started: [], stopped: [] });
    expect(t.audit.map((e) => [e.action, e.targetId, e.buildingId, e.detail.scenario])).toEqual([
      ['simulator.start', 'abc-1', '2200-westlake', 'water-leak'],
      ['simulator.stop', 'abc-1', '2200-westlake', 'water-leak'],
    ]);
  });
});

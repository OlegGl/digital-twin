/**
 * Sign-in, sessions and user administration over an `AuthStore`. SERVER ONLY.
 * No framework imports: the routes in `src/app/api/auth` and `src/app/api/users`
 * are thin wrappers, and unit tests drive this with the in-memory store.
 *
 * A later single-sign-on provider is one more way to reach `startSession`
 * (find or create the user by `authProvider` + `externalSubject`); nothing
 * else here, and nothing in `getSession`, changes.
 */
import { randomUUID } from 'node:crypto';
import {
  DEMO_TENANT_ID,
  PlatformError,
  ROLES,
  USER_STATUSES,
  can,
  type AuditRecorder,
  type Role,
  type Session,
  type User,
  type UserStatus,
} from '@/lib/platform';
import { generateTemporaryPassword, hashPassword, needsRehash, passwordProblem, verifyPassword, type ScryptParams } from './password';
import { DEMO_PERSONAS, getDemoPersona, isDemoPersonaUser, type DemoPersonaKey } from './personas';
import type { AuthStore, SessionRecord, SimulationRun, UserRecord } from './store';
import { hashSessionToken, looksLikeSessionToken, newSessionToken } from './tokens';

const MIN = 60_000;
const HOUR = 60 * MIN;

/** A session ends this long after it was last used … */
export const SESSION_IDLE_MS = 24 * HOUR;
/** … and at the latest this long after sign-in, however much it is used. */
export const SESSION_ABSOLUTE_MS = 30 * 24 * HOUR;
/** `last_seen_at` / `expires_at` are written at most this often per session (not on every request). */
export const SESSION_REFRESH_AFTER_MS = 5 * MIN;

/** Failed sign-ins are counted over this window … */
export const LOGIN_WINDOW_MS = 15 * MIN;
/** … this many per email address … */
export const MAX_FAILURES_PER_EMAIL = 5;
/** … and this many per client address, before sign-in answers 429. */
export const MAX_FAILURES_PER_IP = 20;

/** One-click demo sign-ins allowed per client address in the same window (each one creates a session row). */
export const MAX_DEMO_SIGNINS_PER_IP = 200;

export const MAX_USERS_PER_TENANT = 200;

/** Audit events that belong to no organisation (sign-in attempts on unknown addresses). No tenant can read them. */
export const SYSTEM_AUDIT_TENANT_ID = 'system';

export class InvalidCredentialsError extends PlatformError {
  constructor() {
    // One message for every cause (no such user, wrong password, disabled, no password).
    super('The email or password is not correct', 401, 'invalid-credentials');
    this.name = 'InvalidCredentialsError';
  }
}

export class RateLimitedError extends PlatformError {
  constructor(readonly retryAfterSeconds: number) {
    super('Too many sign-in attempts. Try again in a few minutes.', 429, 'rate-limited');
    this.name = 'RateLimitedError';
  }
}

export class AuthInputError extends PlatformError {
  constructor(message: string, status = 400, code = 'invalid-input') {
    super(message, status, code);
    this.name = 'AuthInputError';
  }
}

export interface RequestContext {
  ip?: string | null;
  userAgent?: string | null;
}

export interface StartedSession {
  /** The opaque token for the cookie. Shown to the browser once; never stored. */
  token: string;
  session: Session;
}

/** What the Users page shows for one user — never the password hash. */
export interface UserSummary extends User {
  activeSessions: number;
  /** A built-in demo persona: shown, but not editable. */
  builtIn: boolean;
  hasPassword: boolean;
}

export interface AuthServiceOptions {
  store: AuthStore;
  audit?: AuditRecorder;
  now?: () => number;
  /** Cheaper hashing for unit tests. */
  scrypt?: ScryptParams;
  /** Whether the one-click demo personas may sign in. */
  demoSignInEnabled?: () => boolean;
  /**
   * How long (ms) a resolved session may be reused by THIS server instance for
   * callers that pass `allowCached` (the request gate). 0 (the default) never
   * reuses. Every request is checked twice — by the gate and by its handler —
   * and this saves the gate's lookup; the handler's check always reads the store.
   */
  sessionCacheMs?: number;
}

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const cleanEmail = (v: unknown) => (typeof v === 'string' ? v.trim().toLowerCase() : '');
const clip = (v: string | null | undefined, n: number) => (v ? v.slice(0, n) : null);

export function toSession(session: SessionRecord, user: UserRecord): Session {
  return {
    id: session.id,
    tenantId: user.tenantId,
    tenantName: user.tenantName,
    user: { id: user.id, name: user.name, email: user.email, role: user.role },
    expiresAt: session.expiresAt,
    demo: isDemoPersonaUser(user.id),
  };
}

function toSummary(u: UserRecord & { activeSessions?: number }): UserSummary {
  return {
    id: u.id, tenantId: u.tenantId, email: u.email, name: u.name, role: u.role, status: u.status,
    authProvider: u.authProvider, createdAt: u.createdAt, updatedAt: u.updatedAt, lastLoginAt: u.lastLoginAt,
    activeSessions: u.activeSessions ?? 0,
    builtIn: isDemoPersonaUser(u.id),
    hasPassword: !!u.passwordHash,
  };
}

export function createAuthService(options: AuthServiceOptions) {
  const { store } = options;
  const clock = options.now ?? Date.now;
  const audit: AuditRecorder = options.audit ?? (async () => null);
  const demoEnabled = options.demoSignInEnabled ?? (() => true);
  const isoNow = () => new Date(clock()).toISOString();
  const cacheMs = options.sessionCacheMs ?? 0;
  /** token hash → the session it resolved to, and when (this instance only; never needed for correctness). */
  const resolved = new Map<string, { session: Session; at: number }>();

  async function startSession(user: UserRecord, ctx: RequestContext): Promise<StartedSession> {
    const now = clock();
    const token = newSessionToken();
    const record: SessionRecord = {
      id: randomUUID(),
      tokenHash: hashSessionToken(token),
      userId: user.id,
      tenantId: user.tenantId,
      createdAt: new Date(now).toISOString(),
      expiresAt: new Date(now + SESSION_IDLE_MS).toISOString(),
      lastSeenAt: new Date(now).toISOString(),
      revokedAt: null,
      ip: clip(ctx.ip, 64),
      userAgent: clip(ctx.userAgent, 300),
    };
    await store.insertSession(record);
    return { token, session: toSession(record, user) };
  }

  return {
    /** Email + password. Throws `InvalidCredentialsError` (401) or `RateLimitedError` (429). */
    async signIn(emailInput: unknown, password: unknown, ctx: RequestContext = {}): Promise<StartedSession> {
      await store.ready();
      const email = cleanEmail(emailInput);
      const emailKey = `email:${email}`;
      const ipKey = ctx.ip ? `ip:${ctx.ip}` : null;
      const keys = [emailKey, ...(ipKey ? [ipKey] : [])];
      const since = new Date(clock() - LOGIN_WINDOW_MS).toISOString();
      const failures = await store.countFailures(keys, since);
      if (failures[emailKey] >= MAX_FAILURES_PER_EMAIL || (ipKey && failures[ipKey] >= MAX_FAILURES_PER_IP)) {
        await audit({ tenantId: SYSTEM_AUDIT_TENANT_ID, actorLabel: 'unknown', action: 'session.login_blocked', target: { type: 'user' }, detail: { email }, ip: ctx.ip ?? null });
        throw new RateLimitedError(Math.ceil(LOGIN_WINDOW_MS / 1000));
      }

      const user = email && typeof password === 'string' ? await store.findUserByEmail(email) : null;
      // Always spend the hashing work, so a miss is not faster than a hit.
      const matches = await verifyPassword(typeof password === 'string' ? password : '', user?.passwordHash ?? null);
      const allowed = !!user && matches && user.authProvider === 'password' && (user.status === 'active' || user.status === 'invited');
      if (!user || !allowed) {
        await store.recordFailure(keys, isoNow());
        await audit({
          // An attempt on an address nobody has is not any organisation's business (it may be a
          // visitor's own mistyped address): it goes to the system log, not to a tenant's audit trail.
          tenantId: user?.tenantId ?? SYSTEM_AUDIT_TENANT_ID,
          actorLabel: user?.name ?? 'unknown',
          action: 'session.login_failed',
          target: { type: 'user', id: user?.id ?? null },
          detail: { email, reason: !user ? 'unknown-user' : !matches ? 'wrong-password' : 'not-allowed' },
          ip: ctx.ip ?? null,
        });
        throw new InvalidCredentialsError();
      }

      await store.clearFailures(emailKey);
      const patch = {
        lastLoginAt: isoNow(),
        ...(user.status === 'invited' ? { status: 'active' as UserStatus } : {}),
        ...(typeof password === 'string' && user.passwordHash && needsRehash(user.passwordHash, options.scrypt)
          ? { passwordHash: await hashPassword(password, options.scrypt) }
          : {}),
      };
      const fresh = (await store.updateUser(user.tenantId, user.id, patch, isoNow())) ?? user;
      const started = await startSession(fresh, ctx);
      await audit({ session: started.session, action: 'session.login', target: { type: 'user', id: user.id }, detail: { method: 'password', email: user.email }, ip: ctx.ip ?? null });
      return started;
    },

    /** One-click sign-in as a built-in demo persona. Works for those three users of the demo tenant and nobody else. */
    async demoSignIn(personaKey: unknown, ctx: RequestContext = {}): Promise<StartedSession> {
      if (!demoEnabled()) throw new AuthInputError('Demo sign-in is switched off', 404, 'demo-disabled');
      const persona = getDemoPersona(personaKey);
      if (!persona) throw new AuthInputError('Unknown demo persona', 400, 'unknown-persona');
      await store.ready();
      if (ctx.ip) {
        const key = `demo:${ctx.ip}`;
        const since = new Date(clock() - LOGIN_WINDOW_MS).toISOString();
        if ((await store.countFailures([key], since))[key] >= MAX_DEMO_SIGNINS_PER_IP) throw new RateLimitedError(Math.ceil(LOGIN_WINDOW_MS / 1000));
        await store.recordFailure([key], isoNow());
      }
      const user = await store.findUserById(persona.userId);
      // The stored row decides, and it must still be the seeded persona — never "any user with this id".
      if (!user || user.tenantId !== DEMO_TENANT_ID || user.role !== persona.role || user.status !== 'active' || user.passwordHash) {
        throw new AuthInputError('This demo persona is not available', 404, 'persona-unavailable');
      }
      const started = await startSession(user, ctx);
      await store.updateUser(user.tenantId, user.id, { lastLoginAt: isoNow() }, isoNow());
      await audit({ session: started.session, action: 'session.login', target: { type: 'user', id: user.id }, detail: { method: 'demo', persona: persona.key, email: user.email }, ip: ctx.ip ?? null });
      return started;
    },

    /**
     * The session a cookie token stands for, or null (unknown, expired, revoked,
     * or its user is no longer active). Extends the expiry when the session is in use.
     *
     * `allowCached` lets the answer come from this instance's short-lived copy
     * (`sessionCacheMs`). Only the request gate asks for that: it runs before
     * EVERY request and is followed by the handler's own check, which always
     * reads the store — so a revoked session can at most still pass the gate
     * for a few seconds, and never reaches data.
     */
    async resolveSession(token: unknown, how: { allowCached?: boolean } = {}): Promise<Session | null> {
      if (!looksLikeSessionToken(token)) return null;
      const tokenHash = hashSessionToken(token);
      const now = clock();
      if (cacheMs > 0 && how.allowCached) {
        const hit = resolved.get(tokenHash);
        if (hit && now - hit.at < cacheMs && Date.parse(hit.session.expiresAt) > now) return hit.session;
        resolved.delete(tokenHash);
      }
      const found = await store.findSessionByTokenHash(tokenHash);
      if (!found) return null;
      const { session, user } = found;
      if (session.revokedAt || Date.parse(session.expiresAt) <= now) return null;
      if (user.status !== 'active') return null;
      if (!(ROLES as readonly string[]).includes(user.role)) return null;
      if (now - Date.parse(session.lastSeenAt) >= SESSION_REFRESH_AFTER_MS) {
        const expiresAt = new Date(Math.min(now + SESSION_IDLE_MS, Date.parse(session.createdAt) + SESSION_ABSOLUTE_MS)).toISOString();
        const lastSeenAt = new Date(now).toISOString();
        // Best effort: a failed refresh must not sign the user out.
        await store.touchSession(session.id, lastSeenAt, expiresAt).then(
          () => {
            session.expiresAt = expiresAt;
            session.lastSeenAt = lastSeenAt;
          },
          (err) => console.warn('[auth] session refresh failed', err),
        );
      }
      const result = toSession(session, user);
      if (cacheMs > 0) {
        if (resolved.size >= 5000) resolved.clear();
        resolved.set(tokenHash, { session: result, at: now });
      }
      return result;
    },

    /** Revokes the session behind a token. True when a live session was ended. */
    async signOut(token: unknown, ctx: RequestContext = {}): Promise<boolean> {
      if (!looksLikeSessionToken(token)) return false;
      resolved.delete(hashSessionToken(token));
      const ended = await store.revokeSessionByTokenHash(hashSessionToken(token), isoNow());
      if (!ended) return false;
      await audit({ session: toSession(ended.session, ended.user), action: 'session.logout', target: { type: 'user', id: ended.user.id }, detail: { email: ended.user.email }, ip: ctx.ip ?? null });
      return true;
    },

    /** The signed-in user changes their own password; their other sessions end. */
    async changeOwnPassword(session: Session, current: unknown, next: unknown, ctx: RequestContext = {}): Promise<void> {
      if (isDemoPersonaUser(session.user.id)) throw new AuthInputError('Built-in demo accounts have no password', 409, 'built-in');
      const problem = passwordProblem(next);
      if (problem) throw new AuthInputError(problem);
      const user = await store.findUserById(session.user.id);
      if (!user || !(await verifyPassword(typeof current === 'string' ? current : '', user.passwordHash))) {
        throw new AuthInputError('The current password is not correct', 400, 'wrong-password');
      }
      await store.updateUser(user.tenantId, user.id, { passwordHash: await hashPassword(next as string, options.scrypt) }, isoNow());
      await store.revokeUserSessions(user.id, isoNow(), session.id);
      resolved.clear();
      await audit({ session, action: 'user.password_change', target: { type: 'user', id: user.id }, ip: ctx.ip ?? null });
    },

    // ── User administration (callers hold `users.manage`; everything is scoped to the caller's tenant) ──

    async listUsers(session: Session): Promise<UserSummary[]> {
      await store.ready();
      return (await store.listUsers(session.tenantId, isoNow())).map(toSummary);
    },

    /**
     * Creates a user in the caller's tenant with a temporary password, which is
     * returned ONCE for the administrator to hand over; only its hash is stored.
     */
    async createUser(
      session: Session,
      input: { email?: unknown; name?: unknown; role?: unknown; password?: unknown },
      ctx: RequestContext = {},
    ): Promise<{ user: UserSummary; temporaryPassword: string }> {
      const email = cleanEmail(input.email);
      const name = typeof input.name === 'string' ? input.name.trim() : '';
      if (!EMAIL.test(email) || email.length > 200) throw new AuthInputError('Enter a valid email address');
      if (name.length < 1 || name.length > 100) throw new AuthInputError('Enter a name (up to 100 characters)');
      if (!(ROLES as readonly unknown[]).includes(input.role)) throw new AuthInputError('Choose a role');
      const supplied = typeof input.password === 'string' && input.password !== '';
      if (supplied) {
        const problem = passwordProblem(input.password);
        if (problem) throw new AuthInputError(problem);
      }
      await store.ready();
      if ((await store.countUsers(session.tenantId)) >= MAX_USERS_PER_TENANT) {
        throw new AuthInputError(`This organisation already has the maximum of ${MAX_USERS_PER_TENANT} users`, 409, 'user-limit');
      }
      const temporaryPassword = supplied ? (input.password as string) : generateTemporaryPassword();
      const created = await store.insertUser({
        id: randomUUID(),
        tenantId: session.tenantId,
        email,
        name,
        role: input.role as Role,
        status: 'invited',
        passwordHash: await hashPassword(temporaryPassword, options.scrypt),
      });
      await audit({ session, action: 'user.create', target: { type: 'user', id: created.id }, detail: { email, name, role: created.role }, ip: ctx.ip ?? null });
      return { user: toSummary(created), temporaryPassword };
    },

    /** Changes a user's name, role or status (active ↔ disabled). Disabling ends the user's sessions. */
    async updateUser(
      session: Session,
      userId: string,
      input: { name?: unknown; role?: unknown; status?: unknown },
      ctx: RequestContext = {},
    ): Promise<UserSummary> {
      const target = await store.findUserById(userId);
      // Another tenant's user is reported exactly like a missing one.
      if (!target || target.tenantId !== session.tenantId) throw new AuthInputError('User not found', 404, 'not-found');
      if (isDemoPersonaUser(target.id)) throw new AuthInputError('Built-in demo accounts cannot be changed', 409, 'built-in');
      const patch: { name?: string; role?: Role; status?: UserStatus } = {};
      if (input.name !== undefined) {
        const name = typeof input.name === 'string' ? input.name.trim() : '';
        if (name.length < 1 || name.length > 100) throw new AuthInputError('Enter a name (up to 100 characters)');
        if (name !== target.name) patch.name = name;
      }
      if (input.role !== undefined) {
        if (!(ROLES as readonly unknown[]).includes(input.role)) throw new AuthInputError('Choose a role');
        if (input.role !== target.role) patch.role = input.role as Role;
      }
      if (input.status !== undefined) {
        if (!(USER_STATUSES as readonly unknown[]).includes(input.status) || input.status === 'invited') {
          throw new AuthInputError('Status must be "active" or "disabled"');
        }
        if (input.status !== target.status) patch.status = input.status as UserStatus;
      }
      if (target.id === session.user.id && (patch.role || patch.status)) {
        // Otherwise the last administrator could lock the organisation out of its own user list.
        throw new AuthInputError('You cannot change your own role or disable your own account', 409, 'self-change');
      }
      if (Object.keys(patch).length === 0) return toSummary(target);
      const updated = await store.updateUser(session.tenantId, target.id, patch, isoNow());
      resolved.clear();
      if (!updated) throw new AuthInputError('User not found', 404, 'not-found');
      let revoked = 0;
      if (patch.status === 'disabled') revoked = await store.revokeUserSessions(target.id, isoNow());
      if (patch.role) {
        await audit({ session, action: 'user.role_change', target: { type: 'user', id: target.id }, detail: { email: target.email, from: target.role, to: patch.role }, ip: ctx.ip ?? null });
      }
      if (patch.status) {
        await audit({ session, action: patch.status === 'disabled' ? 'user.disable' : 'user.enable', target: { type: 'user', id: target.id }, detail: { email: target.email, sessionsRevoked: revoked }, ip: ctx.ip ?? null });
      }
      if (patch.name) {
        await audit({ session, action: 'user.update', target: { type: 'user', id: target.id }, detail: { email: target.email, name: { from: target.name, to: patch.name } }, ip: ctx.ip ?? null });
      }
      return toSummary(updated);
    },

    /** Sets a new temporary password (returned once) and ends the user's sessions. */
    async resetPassword(session: Session, userId: string, ctx: RequestContext = {}): Promise<{ user: UserSummary; temporaryPassword: string }> {
      const target = await store.findUserById(userId);
      if (!target || target.tenantId !== session.tenantId) throw new AuthInputError('User not found', 404, 'not-found');
      if (isDemoPersonaUser(target.id)) throw new AuthInputError('Built-in demo accounts have no password', 409, 'built-in');
      if (target.authProvider !== 'password') throw new AuthInputError('This account signs in through another provider', 409, 'external-account');
      const temporaryPassword = generateTemporaryPassword();
      const updated = await store.updateUser(session.tenantId, target.id, { passwordHash: await hashPassword(temporaryPassword, options.scrypt) }, isoNow());
      if (!updated) throw new AuthInputError('User not found', 404, 'not-found');
      const revoked = await store.revokeUserSessions(target.id, isoNow(), target.id === session.user.id ? session.id : undefined);
      resolved.clear();
      await audit({ session, action: 'user.password_reset', target: { type: 'user', id: target.id }, detail: { email: target.email, sessionsRevoked: revoked }, ip: ctx.ip ?? null });
      return { user: toSummary(updated), temporaryPassword };
    },

    /** Ends every session of a user (signs them out everywhere). */
    async revokeSessions(session: Session, userId: string, ctx: RequestContext = {}): Promise<number> {
      const target = await store.findUserById(userId);
      if (!target || target.tenantId !== session.tenantId) throw new AuthInputError('User not found', 404, 'not-found');
      // A demo persona is shared by every visitor of the public demo: one visitor must not sign the others out.
      if (isDemoPersonaUser(target.id)) throw new AuthInputError('Built-in demo accounts cannot be changed', 409, 'built-in');
      const revoked = await store.revokeUserSessions(target.id, isoNow(), target.id === session.user.id ? session.id : undefined);
      resolved.clear();
      await audit({ session, action: 'user.sessions_revoke', target: { type: 'user', id: target.id }, detail: { email: target.email, sessionsRevoked: revoked }, ip: ctx.ip ?? null });
      return revoked;
    },

    // ── Fault simulator runs ──

    /**
     * Records the simulator runs of someone allowed to run it (`simulator.run`),
     * so that other roles can be shown exactly those. Audits each start and stop once.
     */
    async registerSimulation(session: Session, runs: SimulationRun[], ctx: RequestContext = {}): Promise<{ started: string[]; stopped: string[] }> {
      await store.ready();
      const started = await store.registerSimulationRuns(session.tenantId, runs.map((r) => ({ ...r, startedBy: session.user.id })));
      const stopped = await store.endSimulationRuns(
        session.tenantId,
        runs.filter((r) => r.endedAt && !started.includes(r.runId)).map((r) => ({ runId: r.runId, endedAt: r.endedAt as string })),
      );
      for (const r of runs) {
        const base = { session, target: { type: 'simulation', id: r.runId }, buildingId: r.buildingId, detail: { scenario: r.scenarioId }, ip: ctx.ip ?? null };
        if (started.includes(r.runId)) await audit({ ...base, action: 'simulator.start' });
        if (stopped.includes(r.runId) || (started.includes(r.runId) && r.endedAt)) await audit({ ...base, action: 'simulator.stop' });
      }
      return { started, stopped };
    },

    /**
     * The run ids a session may see: all of them for a role that may run the
     * simulator, otherwise only the ones registered by someone who may.
     */
    async visibleSimulationRuns(session: Session, runIds: string[]): Promise<Set<string>> {
      if (can(session.user.role, 'simulator.run')) return new Set(runIds);
      if (runIds.length === 0) return new Set();
      await store.ready();
      return store.knownSimulationRuns(session.tenantId, runIds);
    },

    /** For scripts and tests: a session for any existing user id, without a password. Never reachable from a route. */
    async startSessionForUser(userId: string, ctx: RequestContext = {}): Promise<StartedSession> {
      const user = await store.findUserById(userId);
      if (!user) throw new Error(`No user ${userId}`);
      return startSession(user, ctx);
    },

    demoPersonas: DEMO_PERSONAS,
  };
}

export type AuthService = ReturnType<typeof createAuthService>;
export type { DemoPersonaKey };

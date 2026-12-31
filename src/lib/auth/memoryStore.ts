/** In-memory `AuthStore` — for unit tests and nothing else (state dies with the process). */
import { DEMO_TENANT } from '@/lib/platform';
import { DEMO_PERSONAS } from './personas';
import { EmailTakenError, type AuthStore, type SessionRecord, type UserRecord } from './store';

export interface MemoryAuthStore extends AuthStore {
  users: Map<string, UserRecord>;
  sessions: Map<string, SessionRecord>;
  tenants: Map<string, string>;
  failures: Array<{ key: string; at: string }>;
  simulationRuns: Map<string, { endedAt: string | null }>;
  /** Adds a tenant (tests of tenant isolation). */
  addTenant(id: string, name: string): void;
}

export function createMemoryAuthStore(seedTime = '2026-01-01T00:00:00.000Z'): MemoryAuthStore {
  const users = new Map<string, UserRecord>();
  const sessions = new Map<string, SessionRecord>();
  const tenants = new Map<string, string>([[DEMO_TENANT.id, DEMO_TENANT.name]]);
  const failures: Array<{ key: string; at: string }> = [];
  const simulationRuns = new Map<string, { endedAt: string | null }>();
  for (const p of DEMO_PERSONAS) {
    users.set(p.userId, {
      id: p.userId, tenantId: p.tenantId, tenantName: DEMO_TENANT.name, email: p.email, name: p.name, role: p.role,
      status: 'active', passwordHash: null, authProvider: 'password', externalSubject: null,
      createdAt: seedTime, updatedAt: seedTime, lastLoginAt: null,
    });
  }
  const live = (s: SessionRecord, now: string) => !s.revokedAt && s.expiresAt > now;
  const withUser = (session: SessionRecord) => {
    const user = users.get(session.userId);
    return user ? { session: { ...session }, user: { ...user } } : null;
  };

  return {
    users, sessions, tenants, failures, simulationRuns,
    addTenant: (id, name) => void tenants.set(id, name),
    ready: async () => {},

    async findUserByEmail(email) {
      const wanted = email.toLowerCase();
      for (const u of users.values()) if (u.email.toLowerCase() === wanted) return { ...u };
      return null;
    },
    async findUserById(id) {
      const u = users.get(id);
      return u ? { ...u } : null;
    },
    async listUsers(tenantId, now) {
      return [...users.values()]
        .filter((u) => u.tenantId === tenantId)
        .sort((a, b) => a.name.localeCompare(b.name))
        .map((u) => ({ ...u, activeSessions: [...sessions.values()].filter((s) => s.userId === u.id && live(s, now)).length }));
    },
    async countUsers(tenantId) {
      return [...users.values()].filter((u) => u.tenantId === tenantId).length;
    },
    async insertUser(input) {
      const email = input.email.toLowerCase();
      for (const u of users.values()) if (u.email.toLowerCase() === email) throw new EmailTakenError();
      const tenantName = tenants.get(input.tenantId);
      if (!tenantName) throw new Error(`Unknown tenant ${input.tenantId}`);
      const now = new Date().toISOString();
      const user: UserRecord = {
        id: input.id, tenantId: input.tenantId, tenantName, email, name: input.name, role: input.role, status: input.status,
        passwordHash: input.passwordHash, authProvider: input.authProvider ?? 'password',
        externalSubject: input.externalSubject ?? null, createdAt: now, updatedAt: now, lastLoginAt: null,
      };
      users.set(user.id, user);
      return { ...user };
    },
    async updateUser(tenantId, id, patch, now) {
      const u = users.get(id);
      if (!u || u.tenantId !== tenantId) return null;
      const next: UserRecord = {
        ...u,
        ...(patch.name !== undefined ? { name: patch.name } : {}),
        ...(patch.role !== undefined ? { role: patch.role } : {}),
        ...(patch.status !== undefined ? { status: patch.status } : {}),
        ...(patch.passwordHash !== undefined ? { passwordHash: patch.passwordHash } : {}),
        ...(patch.lastLoginAt !== undefined ? { lastLoginAt: patch.lastLoginAt } : {}),
        updatedAt: now,
      };
      users.set(id, next);
      return { ...next };
    },

    async insertSession(session) {
      sessions.set(session.id, { ...session });
    },
    async findSessionByTokenHash(tokenHash) {
      for (const s of sessions.values()) if (s.tokenHash === tokenHash) return withUser(s);
      return null;
    },
    async touchSession(id, lastSeenAt, expiresAt) {
      const s = sessions.get(id);
      if (s) sessions.set(id, { ...s, lastSeenAt, expiresAt });
    },
    async revokeSessionByTokenHash(tokenHash, now) {
      for (const s of sessions.values()) {
        if (s.tokenHash !== tokenHash || !live(s, now)) continue;
        const revoked = { ...s, revokedAt: now };
        sessions.set(s.id, revoked);
        return withUser(revoked);
      }
      return null;
    },
    async revokeUserSessions(userId, now, exceptSessionId) {
      let n = 0;
      for (const s of sessions.values()) {
        if (s.userId !== userId || s.id === exceptSessionId || !live(s, now)) continue;
        sessions.set(s.id, { ...s, revokedAt: now });
        n++;
      }
      return n;
    },

    async countFailures(keys, since) {
      const out: Record<string, number> = {};
      for (const k of keys) out[k] = failures.filter((f) => f.key === k && f.at >= since).length;
      return out;
    },
    async recordFailure(keys, at) {
      for (const key of keys) failures.push({ key, at });
    },
    async clearFailures(key) {
      for (let i = failures.length - 1; i >= 0; i--) if (failures[i].key === key) failures.splice(i, 1);
    },

    async registerSimulationRuns(tenantId, runs) {
      const fresh: string[] = [];
      for (const r of runs) {
        const key = `${tenantId}|${r.runId}`;
        if (simulationRuns.has(key)) continue;
        simulationRuns.set(key, { endedAt: r.endedAt });
        fresh.push(r.runId);
      }
      return fresh;
    },
    async endSimulationRuns(tenantId, runs) {
      const ended: string[] = [];
      for (const r of runs) {
        const row = simulationRuns.get(`${tenantId}|${r.runId}`);
        if (!row || row.endedAt) continue;
        row.endedAt = r.endedAt;
        ended.push(r.runId);
      }
      return ended;
    },
    async knownSimulationRuns(tenantId, runIds) {
      return new Set(runIds.filter((id) => simulationRuns.has(`${tenantId}|${id}`)));
    },
  };
}

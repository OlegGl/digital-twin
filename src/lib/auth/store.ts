/**
 * Where identity data lives, as an interface. The Postgres implementation is
 * `pgStore.ts`; unit tests use `memoryStore.ts` and need no database.
 */
import type { Role, UserStatus } from '@/lib/platform';

/** A row of `users`, including the password hash — it never leaves `src/lib/auth`. */
export interface UserRecord {
  id: string;
  tenantId: string;
  tenantName: string;
  email: string;
  name: string;
  role: Role;
  status: UserStatus;
  passwordHash: string | null;
  authProvider: string;
  externalSubject: string | null;
  createdAt: string;
  updatedAt: string;
  lastLoginAt: string | null;
}

export interface SessionRecord {
  id: string;
  tokenHash: string;
  userId: string;
  tenantId: string;
  createdAt: string;
  expiresAt: string;
  lastSeenAt: string;
  revokedAt: string | null;
  ip: string | null;
  userAgent: string | null;
}

export interface NewUser {
  id: string;
  tenantId: string;
  email: string;
  name: string;
  role: Role;
  status: UserStatus;
  passwordHash: string | null;
  authProvider?: string;
  externalSubject?: string | null;
}

export interface UserPatch {
  name?: string;
  role?: Role;
  status?: UserStatus;
  passwordHash?: string | null;
  lastLoginAt?: string;
}

export interface SimulationRun {
  runId: string;
  scenarioId: string;
  buildingId: string | null;
  startedBy: string | null;
  endedAt: string | null;
}

export class EmailTakenError extends Error {
  readonly status = 409;
  readonly code = 'email-taken';
  constructor() {
    super('A user with this email already exists');
    this.name = 'EmailTakenError';
  }
}

export interface AuthStore {
  /** Makes sure the tables and the demo personas exist. Cheap after the first call. */
  ready(): Promise<void>;

  findUserByEmail(email: string): Promise<UserRecord | null>;
  findUserById(id: string): Promise<UserRecord | null>;
  /** Users of ONE tenant, with how many live sessions each has. */
  listUsers(tenantId: string, now: string): Promise<Array<UserRecord & { activeSessions: number }>>;
  countUsers(tenantId: string): Promise<number>;
  /** Throws `EmailTakenError` when the email is in use (in any tenant: it is the sign-in name). */
  insertUser(user: NewUser): Promise<UserRecord>;
  /** Updates a user of the given tenant; null when there is no such user in that tenant. */
  updateUser(tenantId: string, id: string, patch: UserPatch, now: string): Promise<UserRecord | null>;

  insertSession(session: SessionRecord): Promise<void>;
  findSessionByTokenHash(tokenHash: string): Promise<{ session: SessionRecord; user: UserRecord } | null>;
  touchSession(id: string, lastSeenAt: string, expiresAt: string): Promise<void>;
  /** Marks one session revoked; returns it (with its user) when it was live. */
  revokeSessionByTokenHash(tokenHash: string, now: string): Promise<{ session: SessionRecord; user: UserRecord } | null>;
  /** Revokes every live session of a user (optionally keeping one); returns how many. */
  revokeUserSessions(userId: string, now: string, exceptSessionId?: string): Promise<number>;

  /** Failed sign-ins per key since `since`. */
  countFailures(keys: string[], since: string): Promise<Record<string, number>>;
  recordFailure(keys: string[], at: string): Promise<void>;
  clearFailures(key: string): Promise<void>;

  /** Registers simulator runs; returns the run ids that were new. */
  registerSimulationRuns(tenantId: string, runs: SimulationRun[]): Promise<string[]>;
  /** Marks runs ended; returns the run ids that were still open. */
  endSimulationRuns(tenantId: string, runs: Array<{ runId: string; endedAt: string }>): Promise<string[]>;
  /** Which of `runIds` are registered for the tenant. */
  knownSimulationRuns(tenantId: string, runIds: string[]): Promise<Set<string>>;
}

/**
 * Tenants and users. Contracts only — team A owns the behaviour (src/lib/auth).
 */
import { z } from 'zod';
import { RoleSchema } from './roles';

/** The single tenant every existing row belongs to (the `tenant_id` column default). */
export const DEMO_TENANT_ID = 'tenant-demo';
/** The built-in user the placeholder session resolves to. It has no password and cannot sign in. */
export const DEMO_USER_ID = 'user-demo-admin';

const Iso = z.string().datetime({ offset: true });

export const TenantSchema = z.object({
  id: z.string().min(1),
  name: z.string().min(1),
  /** URL-safe short name, unique. */
  slug: z.string().regex(/^[a-z0-9][a-z0-9-]*$/),
  createdAt: Iso,
});
export type Tenant = z.infer<typeof TenantSchema>;

export const USER_STATUSES = ['active', 'invited', 'disabled'] as const;
export const UserStatusSchema = z.enum(USER_STATUSES);
export type UserStatus = z.infer<typeof UserStatusSchema>;

/**
 * A user as the application sees it. The password hash is a column of the
 * `users` table and is deliberately NOT part of this shape: it never leaves
 * the auth module.
 */
export const UserSchema = z.object({
  id: z.string().min(1),
  tenantId: z.string().min(1),
  /** Stored lower-case; unique across all tenants (it is the sign-in name). */
  email: z.string().email(),
  name: z.string().min(1),
  role: RoleSchema,
  status: UserStatusSchema,
  /** 'password' today; a single sign-on provider id later. */
  authProvider: z.string().min(1).default('password'),
  createdAt: Iso,
  updatedAt: Iso,
  lastLoginAt: Iso.nullable().optional(),
});
export type User = z.infer<typeof UserSchema>;

export const DEMO_TENANT: Tenant = {
  id: DEMO_TENANT_ID,
  name: 'Demo',
  slug: 'demo',
  createdAt: '2026-01-01T00:00:00.000Z',
};

export const DEMO_USER: User = {
  id: DEMO_USER_ID,
  tenantId: DEMO_TENANT_ID,
  email: 'demo-admin@example.invalid',
  name: 'Demo admin',
  role: 'admin',
  status: 'active',
  authProvider: 'password',
  createdAt: '2026-01-01T00:00:00.000Z',
  updatedAt: '2026-01-01T00:00:00.000Z',
  lastLoginAt: null,
};

/** A row that may carry its tenant in either spelling; a row without one predates tenants. */
type TenantOwned = { tenantId?: string | null; tenant_id?: string | null };

export interface TenantScope {
  /** Bind this in every query: `WHERE tenant_id = ${scope.tenantId}`. */
  readonly tenantId: string;
  /** Whether a loaded row belongs to this tenant. Rows without a tenant count as the demo tenant's. */
  owns(row: TenantOwned): boolean;
  /** Throws `TenantMismatchError` unless `owns(row)`. */
  assertOwns(row: TenantOwned, what?: string): void;
  /** Adds `tenantId` to a new record about to be stored. */
  stamp<T extends object>(record: T): T & { tenantId: string };
}

export class TenantMismatchError extends Error {
  readonly status = 404;
  constructor(what = 'Record') {
    // Reported as "not found": a caller must not learn that another tenant's record exists.
    super(`${what} not found`);
    this.name = 'TenantMismatchError';
  }
}

/**
 * The one way features scope data to the caller's tenant.
 *
 *   const scope = tenantScope(session);
 *   await sql`SELECT … FROM incidents WHERE tenant_id = ${scope.tenantId} AND id = ${id}`;
 */
export function tenantScope(source: { tenantId: string }): TenantScope {
  const tenantId = source.tenantId;
  if (!tenantId) throw new Error('tenantScope: a tenant id is required');
  const owns = (row: TenantOwned) => (row.tenantId ?? row.tenant_id ?? DEMO_TENANT_ID) === tenantId;
  return {
    tenantId,
    owns,
    assertOwns(row, what) {
      if (!owns(row)) throw new TenantMismatchError(what);
    },
    stamp: (record) => ({ ...record, tenantId }),
  };
}

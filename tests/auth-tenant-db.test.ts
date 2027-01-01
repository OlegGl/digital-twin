/**
 * Tenant isolation and the session store against REAL Postgres. Opt-in — the
 * unit tests need no database, so this file is skipped unless it is asked for:
 *
 *   AUTH_DB_TESTS=1 DATABASE_URL=postgres://postgres:postgres@db.localtest.me:5441/main \
 *     NEON_LOCAL_PROXY=db.localtest.me:4451 npx vitest run tests/auth-tenant-db.test.ts
 *
 * Use a local team database (docs/PARALLEL_DEV.md), never production. It
 * creates one extra tenant with one building and removes both afterwards.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { runWithTenant } from '@/lib/auth/tenantContext';
import { DEMO_TENANT_ID } from '@/lib/platform';
import { westlake } from './helpers';

const enabled = !!process.env.AUTH_DB_TESTS && !!process.env.DATABASE_URL;
const OTHER = 'tenant-isolation-test';
const BUILDING = 'isolation-test-building';

describe.skipIf(!enabled)('tenant isolation on Postgres', () => {
  const asOther = <T>(fn: () => T) => runWithTenant(OTHER, fn);
  const asDemo = <T>(fn: () => T) => runWithTenant(DEMO_TENANT_ID, fn);
  const floor = westlake.floors[0];
  const config = {
    ...westlake,
    id: BUILDING,
    name: 'Isolation test building',
    floors: [{ ...floor, id: `${BUILDING}-f1`, sensors: floor.sensors.slice(0, 2).map((s, i) => ({ ...s, id: `${BUILDING}-s${i}` })) }],
    systems: [],
    structures: undefined,
    site: undefined,
  };
  const record = {
    id: 'isolation-alert', buildingId: BUILDING, scope: '', sensorId: `${BUILDING}-s0`, faultType: 'water-leak', severity: 'critical',
    condition: 'active', workflow: 'new', startedAt: '2026-06-01T00:00:00Z', detectedAt: '2026-06-01T00:05:00Z', snapshot: { id: 'isolation-alert' },
    firstSeen: '2026-06-01T00:05:00Z', updatedAt: '2026-06-01T00:05:00Z',
  } as never;

  async function cleanUp() {
    const { sql } = await import('@/lib/db');
    await sql`DELETE FROM alert_actions WHERE building_id = ${BUILDING}`;
    await sql`DELETE FROM alerts WHERE building_id = ${BUILDING}`;
    await sql`DELETE FROM buildings WHERE id = ${BUILDING}`;
    await sql`DELETE FROM sessions WHERE tenant_id = ${OTHER}`;
    await sql`DELETE FROM users WHERE tenant_id = ${OTHER}`;
    await sql`DELETE FROM tenants WHERE id = ${OTHER}`;
  }

  beforeAll(async () => {
    const { ensureAuthSchema } = await import('@/lib/auth/pgStore');
    await ensureAuthSchema();
    await cleanUp();
    const { sql } = await import('@/lib/db');
    await sql`INSERT INTO tenants (id, name, slug) VALUES (${OTHER}, 'Isolation test', 'isolation-test')`;
  });
  afterAll(cleanUp);

  it("the second tenant's building is invisible to the first, and the other way round", async () => {
    const { deleteBuilding, getBuildingById, listBuildings, saveBuildingConfig } = await import('@/lib/dbQueries');
    await asOther(() => saveBuildingConfig(config as never));

    expect((await asOther(() => listBuildings())).map((b) => b.id)).toEqual([BUILDING]);
    expect((await asDemo(() => listBuildings())).map((b) => b.id)).not.toContain(BUILDING);
    expect((await asDemo(() => listBuildings())).map((b) => b.id)).toContain('2200-westlake');
    expect((await asOther(() => listBuildings())).map((b) => b.id)).not.toContain('2200-westlake');

    expect(await asOther(() => getBuildingById(BUILDING))).toMatchObject({ id: BUILDING });
    expect(await asDemo(() => getBuildingById(BUILDING))).toBeNull();
    expect(await asOther(() => getBuildingById('2200-westlake'))).toBeNull();

    // the first tenant can neither overwrite nor delete it
    await expect(asDemo(() => saveBuildingConfig({ ...config, name: 'Hijacked' } as never))).rejects.toMatchObject({ status: 404 });
    await asDemo(() => deleteBuilding(BUILDING));
    expect(await asOther(() => getBuildingById(BUILDING))).toMatchObject({ name: 'Isolation test building' });
  });

  it("the second tenant's alerts and actions are invisible to the first", async () => {
    const { pgStore } = await import('@/lib/monitoring/pgStore');
    await asOther(() => pgStore.saveRecords([record]));
    await asOther(() => pgStore.addAction({ buildingId: BUILDING, scope: '', alertId: 'isolation-alert', action: 'acknowledge', actor: 'Tester', workflow: 'acknowledged' }));

    const own = await asOther(() => pgStore.load(BUILDING, ['']));
    expect(own.records.map((r) => [r.id, r.workflow])).toEqual([['isolation-alert', 'acknowledged']]);
    expect(own.actions.map((a) => a.action)).toEqual(['acknowledge']);

    const foreign = await asDemo(() => pgStore.load(BUILDING, ['']));
    expect(foreign).toEqual({ records: [], actions: [] });

    // a write from the first tenant on the same key changes nothing of the second's
    await asDemo(() => pgStore.saveRecords([{ ...(record as object), severity: 'warning' } as never]));
    await asDemo(() => pgStore.addAction({ buildingId: BUILDING, scope: '', alertId: 'isolation-alert', action: 'resolve', actor: 'Intruder', note: 'x', workflow: 'resolved' }));
    const after = await asOther(() => pgStore.load(BUILDING, ['']));
    expect(after.records.map((r) => [r.severity, r.workflow])).toEqual([['critical', 'acknowledged']]);
    expect(after.actions.map((a) => a.actor)).toEqual(['Tester']);
  });

  it('sessions, users and the audit trail on Postgres', async () => {
    const { auth } = await import('@/lib/auth');
    const { listAuditEvents } = await import('@/lib/auth/auditLog');
    const demoAdmin = await auth().demoSignIn('admin', { ip: '203.0.113.50' });
    expect(await auth().resolveSession(demoAdmin.token)).toMatchObject({ tenantId: DEMO_TENANT_ID, user: { role: 'admin' }, demo: true });

    const { sql } = await import('@/lib/db');
    const stored = await sql`SELECT token_hash FROM sessions WHERE id = ${demoAdmin.session.id}`;
    expect(stored[0].token_hash).toMatch(/^[0-9a-f]{64}$/);
    expect(stored[0].token_hash).not.toBe(demoAdmin.token);

    await sql`INSERT INTO users (id, tenant_id, email, name, role) VALUES ('isolation-admin', ${OTHER}, 'admin@isolation-test.example.invalid', 'Other admin', 'admin')`;
    const other = await auth().startSessionForUser('isolation-admin');
    expect((await auth().listUsers(other.session)).map((u) => u.id)).toEqual(['isolation-admin']);
    expect((await auth().listUsers(demoAdmin.session)).map((u) => u.id)).not.toContain('isolation-admin');
    await expect(auth().updateUser(demoAdmin.session, 'isolation-admin', { role: 'viewer' })).rejects.toMatchObject({ status: 404 });

    const demoLog = await listAuditEvents({ tenantId: DEMO_TENANT_ID }, { action: 'session.', limit: 5 });
    expect(demoLog.events[0]).toMatchObject({ action: 'session.login', actorUserId: 'user-demo-admin', ip: '203.0.113.50' });
    expect((await listAuditEvents({ tenantId: OTHER })).events.filter((e) => e.tenantId !== OTHER)).toEqual([]);

    expect(await auth().signOut(demoAdmin.token)).toBe(true);
    await auth().signOut(other.token);
    // the default service keeps a resolved session for a few seconds only on THIS instance, and sign-out drops it
    expect(await auth().resolveSession(demoAdmin.token)).toBeNull();
  });
});

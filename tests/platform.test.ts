/**
 * Platform contracts (src/lib/platform): the permission matrix, freshness,
 * money formatting, tenant scoping, the session gate, the audit recorder and
 * the shape of the migration.
 */
import { describe, expect, it } from 'vitest';
import {
  ACTIONS,
  ADMIN_AREA_ACTIONS,
  DEMO_TENANT_ID,
  IncidentSchema,
  IntegrationSchema,
  MoneySchema,
  NotSignedInError,
  PERMISSIONS,
  PermissionDeniedError,
  ROLES,
  TenantMismatchError,
  UserSchema,
  WorkOrderSchema,
  addMoney,
  ageSeconds,
  can,
  canAny,
  canOpenAdmin,
  canTransitionIncident,
  canTransitionWorkOrder,
  describeFreshness,
  formatAge,
  formatAmount,
  formatMoney,
  formatMoneyRange,
  formatUpdated,
  freshnessStatus,
  hasPermission,
  integrationFreshness,
  money,
  originMark,
  requirePermission,
  scaleMoney,
  tenantScope,
  toErrorResponse,
  toPublicIntegration,
  type Action,
  type Integration,
  type Role,
  type Session,
} from '@/lib/platform';
import { buildAuditEvent, createAuditRecorder, type AuditEvent, type AuditSink } from '@/lib/platform/audit';
import { demoSession, getSession, readCookie, requireSession, sessionInfo } from '@/lib/platform/getSession';
import {
  PLATFORM_DDL,
  TENANT_COLUMN_TABLES,
  appliedVersionQuery,
  ddlFingerprint,
  migrationStatements,
} from '@/lib/platform/schema';

const sessionOf = (role: Role): Session => ({ ...demoSession(0), user: { id: `u-${role}`, name: role, email: `${role}@example.invalid`, role } });
const granted = (role: Role) => ACTIONS.filter((a) => can(role, a)).sort();

describe('roles and permissions', () => {
  it('has exactly the six roles', () => {
    expect([...ROLES]).toEqual(['admin', 'manager', 'operator', 'technician', 'owner', 'viewer']);
  });

  it('the whole matrix, role by role', () => {
    const matrix = Object.fromEntries(ROLES.map((r) => [r, granted(r)]));
    expect(matrix).toEqual({
      admin: [...ACTIONS].sort(),
      manager: ['alerts.act', 'audit.view', 'financials.view', 'incidents.manage', 'view', 'whatif.run', 'workorders.dispatch', 'workorders.update'],
      operator: ['alerts.act', 'financials.view', 'incidents.manage', 'simulator.run', 'view', 'whatif.run', 'workorders.dispatch', 'workorders.update'],
      technician: ['alerts.act', 'view', 'workorders.update'],
      owner: ['audit.view', 'financials.view', 'view', 'whatif.run'],
      viewer: ['view'],
    });
  });

  it('persona: Admin may do everything', () => {
    for (const action of ACTIONS) expect(can('admin', action), action).toBe(true);
    expect(canOpenAdmin('admin')).toBe(true);
  });

  it('persona: Property manager sees everything incl. financials and runs the response, but configures nothing', () => {
    const yes: Action[] = ['view', 'financials.view', 'alerts.act', 'incidents.manage', 'workorders.dispatch', 'whatif.run'];
    const no: Action[] = ['users.manage', 'integrations.manage', 'costs.edit', 'buildings.edit', 'simulator.run'];
    for (const a of yes) expect(can('manager', a), a).toBe(true);
    for (const a of no) expect(can('manager', a), a).toBe(false);
    expect(canOpenAdmin('manager')).toBe(false);
  });

  it('persona: Technician works their work orders and acknowledges alerts — no money, no admin, no dispatch, no simulator', () => {
    const yes: Action[] = ['view', 'workorders.update', 'alerts.act'];
    const no: Action[] = [
      'financials.view', 'workorders.dispatch', 'simulator.run', 'users.manage', 'integrations.manage',
      'costs.edit', 'buildings.edit', 'incidents.manage', 'whatif.run', 'audit.view',
    ];
    for (const a of yes) expect(can('technician', a), a).toBe(true);
    for (const a of no) expect(can('technician', a), a).toBe(false);
    expect(canOpenAdmin('technician')).toBe(false);
    // Together the two lists cover every action: nothing is left undecided for this persona.
    expect([...yes, ...no].sort()).toEqual([...ACTIONS].sort());
  });

  it('only the administrator reaches the admin area and its sections', () => {
    for (const role of ROLES) {
      expect(canOpenAdmin(role), role).toBe(role === 'admin');
      for (const a of ADMIN_AREA_ACTIONS) expect(can(role, a), `${role} ${a}`).toBe(role === 'admin');
    }
  });

  it('every role can view; every grant is a known action; nothing is granted twice', () => {
    for (const role of ROLES) {
      expect(can(role, 'view')).toBe(true);
      for (const a of PERMISSIONS[role]) expect(ACTIONS).toContain(a);
      expect(new Set(PERMISSIONS[role]).size).toBe(PERMISSIONS[role].length);
    }
  });

  it('a missing or unknown role may do nothing', () => {
    expect(can(null, 'view')).toBe(false);
    expect(can(undefined, 'view')).toBe(false);
    expect(can('superuser' as Role, 'view')).toBe(false);
    expect(canAny('viewer', ['costs.edit', 'view'])).toBe(true);
    expect(canAny('viewer', ['costs.edit'])).toBe(false);
    expect(canAny('admin', [])).toBe(false);
  });
});

describe('session gate', () => {
  it('the placeholder session is the demo administrator of the demo tenant', async () => {
    const s = await getSession();
    expect(s).toMatchObject({ tenantId: DEMO_TENANT_ID, demo: true, user: { role: 'admin' } });
    expect(await requireSession(new Request('http://x/'))).toMatchObject({ tenantId: DEMO_TENANT_ID });
    expect(sessionInfo(s).permissions).toEqual([...ACTIONS]);
    expect(sessionInfo(null)).toEqual({ session: null, permissions: [] });
  });

  it('requirePermission returns the session, or throws 401 / 403', () => {
    const tech = sessionOf('technician');
    expect(requirePermission(tech, 'workorders.update')).toBe(tech);
    expect(() => requirePermission(null, 'view')).toThrow(NotSignedInError);
    expect(() => requirePermission(tech, 'financials.view')).toThrow(PermissionDeniedError);
    expect(hasPermission(tech, 'financials.view')).toBe(false);
    expect(hasPermission(null, 'view')).toBe(false);
    expect(hasPermission(sessionOf('manager'), 'financials.view')).toBe(true);
  });

  it('toErrorResponse maps platform errors to JSON responses and ignores the rest', async () => {
    const denied = toErrorResponse(new PermissionDeniedError('costs.edit'))!;
    expect(denied.status).toBe(403);
    expect(await denied.json()).toEqual({ error: 'You do not have permission to do this', code: 'permission-denied' });
    expect(toErrorResponse(new NotSignedInError())!.status).toBe(401);
    expect(toErrorResponse(new TenantMismatchError('Incident'))!.status).toBe(404);
    expect(toErrorResponse(new Error('boom'))).toBeNull();
    expect(toErrorResponse('boom')).toBeNull();
  });

  it('readCookie reads from a Request, Headers, or a cookie store', () => {
    const req = new Request('http://x/', { headers: { cookie: 'a=1; dt_session=tok%20en; b=2' } });
    expect(readCookie(req, 'dt_session')).toBe('tok en');
    expect(readCookie(req, 'missing')).toBeNull();
    expect(readCookie(new Headers({ cookie: 'dt_session=abc' }), 'dt_session')).toBe('abc');
    expect(readCookie({ get: (n) => (n === 'dt_session' ? { value: 'xyz' } : undefined) }, 'dt_session')).toBe('xyz');
    expect(readCookie({ cookies: { get: () => ({ value: 'jar' }) } } as never, 'dt_session')).toBe('jar');
    expect(readCookie(null, 'dt_session')).toBeNull();
  });
});

describe('tenantScope', () => {
  it('owns rows of its tenant in either spelling; rows without a tenant belong to the demo tenant', () => {
    const demo = tenantScope({ tenantId: DEMO_TENANT_ID });
    const other = tenantScope({ tenantId: 'tenant-b' });
    expect(demo.owns({ tenantId: DEMO_TENANT_ID })).toBe(true);
    expect(demo.owns({ tenant_id: DEMO_TENANT_ID })).toBe(true);
    expect(demo.owns({})).toBe(true);
    expect(other.owns({})).toBe(false);
    expect(other.owns({ tenant_id: 'tenant-b' })).toBe(true);
    expect(demo.owns({ tenantId: 'tenant-b' })).toBe(false);
    expect(() => other.assertOwns({ tenantId: DEMO_TENANT_ID }, 'Incident')).toThrow('Incident not found');
    expect(() => demo.assertOwns({ tenantId: DEMO_TENANT_ID })).not.toThrow();
    expect(other.stamp({ id: 'x' })).toEqual({ id: 'x', tenantId: 'tenant-b' });
    expect(() => tenantScope({ tenantId: '' })).toThrow();
  });
});

describe('freshness', () => {
  const now = Date.parse('2026-06-01T12:00:00Z');
  const ago = (seconds: number) => new Date(now - seconds * 1000).toISOString();
  const status = (age: number | null, cadence: number | null) =>
    freshnessStatus({ observedAt: age === null ? null : ago(age), expectedCadenceSeconds: cadence }, now);

  it('fresh up to 1.5 × cadence, late up to 3 ×, stale beyond', () => {
    expect(status(0, 300)).toBe('fresh');
    expect(status(450, 300)).toBe('fresh');
    expect(status(451, 300)).toBe('late');
    expect(status(900, 300)).toBe('late');
    expect(status(901, 300)).toBe('stale');
    expect(status(86_400 * 3, 86_400)).toBe('late');
  });

  it('unknown without an observation or without an expected cadence', () => {
    expect(status(null, 300)).toBe('unknown');
    expect(status(10, null)).toBe('unknown');
    expect(status(10, 0)).toBe('unknown');
    expect(freshnessStatus({ observedAt: 'not a date', expectedCadenceSeconds: 300 }, now)).toBe('unknown');
  });

  it('a timestamp in the future (clock skew) counts as just observed', () => {
    expect(ageSeconds(ago(-120), now)).toBe(0);
    expect(status(-120, 60)).toBe('fresh');
  });

  it('formats the age for people', () => {
    expect(formatAge(ago(5), now)).toBe('just now');
    expect(formatAge(ago(59), now)).toBe('just now');
    expect(formatAge(ago(60), now)).toBe('1 min ago');
    expect(formatUpdated(ago(3 * 60 + 20), now)).toBe('updated 3 min ago');
    expect(formatAge(ago(59 * 60 + 59), now)).toBe('59 min ago');
    expect(formatAge(ago(2 * 3600), now)).toBe('2 h ago');
    expect(formatAge(ago(47 * 3600), now)).toBe('47 h ago');
    expect(formatAge(ago(48 * 3600), now)).toBe('2 days ago');
    expect(formatAge(null, now)).toBe('never');
    expect(formatUpdated(null, now)).toBe('no data yet');
    expect(formatUpdated(ago(30), new Date(now))).toBe('updated just now');
  });

  it('describeFreshness gives status, age and label together', () => {
    expect(describeFreshness({ observedAt: ago(600), expectedCadenceSeconds: 300 }, now)).toEqual({
      status: 'late', ageSeconds: 600, label: 'updated 10 min ago',
    });
    expect(describeFreshness({ observedAt: null, expectedCadenceSeconds: 300 }, now)).toEqual({
      status: 'unknown', ageSeconds: null, label: 'no data yet',
    });
  });

  it('originMark maps to the two on-screen marks', () => {
    expect(originMark('real')).toBe('real');
    expect(originMark('generated')).toBe('test');
    expect(originMark('configured')).toBeNull();
  });
});

describe('money', () => {
  it('formats amounts in whole units, cents only for small fractions', () => {
    expect(formatAmount(1250)).toBe('$1,250');
    expect(formatAmount(1249.6)).toBe('$1,250');
    expect(formatAmount(0)).toBe('$0');
    expect(formatAmount(0.14)).toBe('$0.14');
    expect(formatAmount(7)).toBe('$7');
    expect(formatAmount(-320)).toBe('-$320');
    expect(formatAmount(99, 'EUR')).toBe('€99');
  });

  it('formats a range with its expected value, collapsing when there is no spread', () => {
    const m = money(1200, 2100, 3400, 'USD', ['a1']);
    expect(formatMoneyRange(m)).toBe('$1,200 – $3,400');
    expect(formatMoney(m)).toBe('$1,200 – $3,400 (expected $2,100)');
    expect(formatMoney(money(500, 500, 500))).toBe('$500');
    expect(formatMoney(money(500.2, 500.3, 500.4))).toBe('$500');
  });

  it('money() orders its figures and de-duplicates the basis', () => {
    expect(money(30, 10, 20, 'USD', ['x', 'x', 'y'])).toEqual({ low: 10, expected: 20, high: 30, currency: 'USD', basis: ['x', 'y'] });
    expect(MoneySchema.safeParse(money(1, 2, 3)).success).toBe(true);
    expect(MoneySchema.safeParse({ low: 3, expected: 2, high: 1, currency: 'USD', basis: [] }).success).toBe(false);
    expect(MoneySchema.safeParse({ low: 1, expected: 2, high: 3, currency: 'usd', basis: [] }).success).toBe(false);
  });

  it('adds and scales ranges', () => {
    const sum = addMoney(money(1, 2, 3, 'USD', ['a']), money(10, 20, 30, 'USD', ['b', 'a']));
    expect(sum).toEqual({ low: 11, expected: 22, high: 33, currency: 'USD', basis: ['a', 'b'] });
    expect(() => addMoney(money(1, 2, 3, 'USD'), money(1, 2, 3, 'EUR'))).toThrow();
    expect(scaleMoney(money(1, 2, 3, 'USD', ['a']), 4)).toEqual({ low: 4, expected: 8, high: 12, currency: 'USD', basis: ['a'] });
    expect(() => scaleMoney(money(1, 2, 3), -1)).toThrow();
  });
});

describe('contracts', () => {
  const t = '2026-06-01T12:00:00.000Z';

  it('lifecycles: closed and completed are final', () => {
    expect(canTransitionIncident('open', 'dispatched')).toBe(true);
    expect(canTransitionIncident('resolved', 'open')).toBe(true);
    expect(canTransitionIncident('closed', 'open')).toBe(false);
    expect(canTransitionWorkOrder('requested', 'assigned')).toBe(true);
    expect(canTransitionWorkOrder('on_hold', 'in_progress')).toBe(true);
    expect(canTransitionWorkOrder('completed', 'in_progress')).toBe(false);
    expect(canTransitionWorkOrder('cancelled', 'requested')).toBe(false);
  });

  it('an incident and a work order parse', () => {
    const incident = IncidentSchema.parse({
      id: 'i1', tenantId: DEMO_TENANT_ID, buildingId: 'b1', title: 'Chiller plant', severity: 'critical', status: 'open',
      alertIds: ['a1', 'a2'], affectedSensorIds: ['s1'], affectedEquipmentIds: ['n1'], openedAt: t, updatedAt: t,
      costEstimate: money(100, 200, 300, 'USD', ['labour.hvac.hourly']),
    });
    expect(incident.scope).toBe('');
    const order = WorkOrderSchema.parse({
      id: 'w1', tenantId: DEMO_TENANT_ID, buildingId: 'b1', incidentId: 'i1', externalSystem: 'mock', externalId: null,
      title: 'Check chiller', priority: 'high', status: 'requested', assignee: null, eta: null, notes: [], attachments: [],
      labourHours: null, createdAt: t, updatedAt: t,
    });
    expect(order.description).toBe('');
    expect(IncidentSchema.safeParse({ ...incident, status: 'done' }).success).toBe(false);
  });

  it('a user never carries a password hash', () => {
    const user = UserSchema.parse({
      id: 'u1', tenantId: DEMO_TENANT_ID, email: 'a@example.com', name: 'A', role: 'manager', status: 'active',
      createdAt: t, updatedAt: t, passwordHash: 'secret',
    });
    expect(user).not.toHaveProperty('passwordHash');
    expect(user.authProvider).toBe('password');
  });

  it('the public form of an integration has no secret reference', () => {
    const integration: Integration = IntegrationSchema.parse({
      id: 'int1', tenantId: DEMO_TENANT_ID, buildingId: null, kind: 'weather', name: 'Weather', direction: 'read', status: 'ok',
      expectedCadenceSeconds: 3600, lastReceivedAt: t, lastError: null, config: { station: 'KBFI' },
      secretRef: 'env:WEATHER_API_KEY', createdAt: t, updatedAt: t,
    });
    const pub = toPublicIntegration(integration);
    expect(pub).not.toHaveProperty('secretRef');
    expect(pub.hasSecret).toBe(true);
    expect(JSON.stringify(pub)).not.toContain('WEATHER_API_KEY');
    expect(toPublicIntegration({ ...integration, secretRef: null }).hasSecret).toBe(false);
    expect(integrationFreshness(integration)).toEqual({ observedAt: t, expectedCadenceSeconds: 3600, origin: 'real' });
  });
});

describe('audit', () => {
  const session = sessionOf('manager');
  const input = { session, action: 'incident.close', target: { type: 'incident', id: 'i1' }, buildingId: 'b1', detail: { reason: 'fixed' } };

  it('builds the stored event from a session', () => {
    const e = buildAuditEvent(input, Date.parse('2026-06-01T12:00:00Z'), 'id-1');
    expect(e).toEqual({
      id: 'id-1', tenantId: DEMO_TENANT_ID, at: '2026-06-01T12:00:00.000Z', actorUserId: 'u-manager', actorLabel: 'manager',
      actorRole: 'manager', action: 'incident.close', targetType: 'incident', targetId: 'i1', buildingId: 'b1',
      detail: { reason: 'fixed' }, ip: null,
    });
  });

  it('a system event needs a tenant and is attributed to "system"', () => {
    const e = buildAuditEvent({ tenantId: 't1', action: 'integration.error', target: { type: 'integration' } });
    expect(e).toMatchObject({ tenantId: 't1', actorUserId: null, actorLabel: 'system', actorRole: null, targetId: null });
    expect(() => buildAuditEvent({ action: 'integration.error', target: { type: 'integration' } })).toThrow();
  });

  it('records to the sink and returns the event', async () => {
    const written: AuditEvent[] = [];
    const sink: AuditSink = { write: async (e) => void written.push(e) };
    const warnings: string[] = [];
    const record = createAuditRecorder(sink, (m) => warnings.push(m));
    const e = await record(input);
    expect(written).toHaveLength(1);
    expect(written[0]).toBe(e);
    expect(e).toMatchObject({ action: 'incident.close', targetId: 'i1', actorUserId: 'u-manager' });
    expect(warnings).toEqual([]);
  });

  it('an unavailable store is a warning, never an error', async () => {
    const warnings: string[] = [];
    const record = createAuditRecorder({ write: async () => { throw new Error('connection refused'); } }, (m) => warnings.push(m));
    await expect(record(input)).resolves.toBeNull();
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toContain('incident.close');
  });

  it('an invalid event is dropped with a warning and nothing is written', async () => {
    const written: AuditEvent[] = [];
    const warnings: string[] = [];
    const record = createAuditRecorder({ write: async (e) => void written.push(e) }, (m) => warnings.push(m));
    await expect(record({ ...input, action: 'Not An Action' })).resolves.toBeNull();
    expect(written).toEqual([]);
    expect(warnings).toHaveLength(1);
  });
});

describe('platform migration', () => {
  const all = PLATFORM_DDL.join('\n;\n');

  it('is additive only', () => {
    expect(all).not.toMatch(/\bDROP\b|\bRENAME\b|\bTRUNCATE\b|\bDELETE\s+FROM\b|\bALTER\s+COLUMN\b|\bUPDATE\s+\w+\s+SET\b/i);
    for (const s of PLATFORM_DDL) {
      if (/^\s*CREATE TABLE/i.test(s)) expect(s).toMatch(/CREATE TABLE IF NOT EXISTS/);
      if (/^\s*CREATE (UNIQUE )?INDEX/i.test(s)) expect(s).toMatch(/INDEX IF NOT EXISTS/);
      if (/^\s*INSERT/i.test(s)) expect(s).toMatch(/ON CONFLICT DO NOTHING/);
      if (/ALTER TABLE/i.test(s)) expect(s).toMatch(/ADD COLUMN IF NOT EXISTS tenant_id TEXT NOT NULL DEFAULT 'tenant-demo'/);
    }
  });

  it('creates every platform table', () => {
    for (const table of [
      'tenants', 'users', 'sessions', 'audit_events', 'incidents', 'incident_alerts', 'work_orders',
      'work_order_notes', 'integrations', 'tariffs', 'cost_assumptions',
    ]) {
      expect(all, table).toContain(`CREATE TABLE IF NOT EXISTS ${table} (`);
    }
  });

  it('adds tenant_id to the existing tenant tables, guarded, and leaves the readings hypertable alone', () => {
    expect([...TENANT_COLUMN_TABLES]).toEqual(['buildings', 'alerts', 'alert_actions', 'real_sensors']);
    for (const table of TENANT_COLUMN_TABLES) {
      const s = PLATFORM_DDL.find((d) => d.includes(`ALTER TABLE ${table} `))!;
      expect(s, table).toContain(`to_regclass('${table}') IS NOT NULL`);
      expect(s, table).toContain("attname = 'tenant_id'");
    }
    expect(all).not.toContain('sensor_readings');
  });

  it('runs under a lock timeout and records the applied version', () => {
    const run = migrationStatements('platform', PLATFORM_DDL);
    expect(run[0]).toMatch(/SET LOCAL lock_timeout/);
    expect(run.at(-1)).toContain(`'schema:platform', '${ddlFingerprint(PLATFORM_DDL)}'`);
    expect(migrationStatements('platform', PLATFORM_DDL, { record: false })).toHaveLength(run.length - 1);
    expect(appliedVersionQuery('platform')).toContain("'schema:platform'");
    expect(() => migrationStatements("x'; DROP", [])).toThrow();
    expect(ddlFingerprint(['a', 'b'])).not.toBe(ddlFingerprint(['ab']));
    expect(ddlFingerprint([...PLATFORM_DDL, 'SELECT 1'])).not.toBe(ddlFingerprint(PLATFORM_DDL));
  });
});

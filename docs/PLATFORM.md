# Platform layer

The small shared layer under the multi-user system: contracts, the database
schema, the session and permission plumbing, the audit helper and the admin
shell. Five teams build on it in parallel; this page is what they share.

- Contracts and helpers: `src/lib/platform/`
- Parallel worktrees, per-team databases and ports: [PARALLEL_DEV.md](PARALLEL_DEV.md)

## 1. Hosting constraints

The demo runs on **Vercel's free Hobby tier**. Design for:

| Constraint | Consequence |
|---|---|
| Scheduled jobs run at most **once per day** | Nothing may depend on a frequent timer. Anything periodic (polling a feed, syncing work orders, expiring sessions, purging) must **also work lazily on request**: do it when a page or API call needs the result and the stored copy is older than its cadence. |
| Functions have **short time limits** | One request does one small thing. No long loops, no waiting on slow outside systems; time out and report `stale` instead. |
| **No always-on process** | No in-memory queues, timers or caches that must survive between requests. State lives in Postgres. |
| **No websockets** | The browser polls (as the alerts view does today). |

So:

- **Ingestion is HTTPS push** to `POST /api/ingest` (gateways and LoRaWAN network servers post readings). We do not hold connections open to devices.
- **Detection stays request-driven**, as it is now: alerts are evaluated when they are asked for.
- **Schema changes are applied lazily** on first use (`ensurePlatformSchema()`), because there is no deploy-time migration step.

The **production target later is Google Cloud**. Keep the core portable:

- plain **Postgres** (through `src/lib/db.ts`) and plain **HTTP** — no Vercel-only SDKs (KV, Blob, Edge Config, `@vercel/*`), no edge-runtime-only APIs in `src/lib`;
- secrets are read from environment variables behind a reference (`Integration.secretRef`, e.g. `env:WEATHER_API_KEY`), so a secret manager can replace them;
- outside systems are reached through small interfaces (`MaintenanceConnector`) implemented with `fetch`.

## 2. Contracts (`src/lib/platform`)

Three entry points:

| Import | Use from | Contains |
|---|---|---|
| `@/lib/platform` | anywhere (pure: no database, no framework) | types, zod schemas, `can`, freshness, money, `tenantScope`, `requirePermission` |
| `@/lib/platform/server` | route handlers, server components, scripts | everything above plus `getSession`, `requireSession`, `recordAudit`, `ensurePlatformSchema`, `createSchemaEnsurer` |
| `@/lib/platform/client` | client components | `useSession()` |

| Contract | File | Owner of the behaviour |
|---|---|---|
| `Role`, `Action`, `PERMISSIONS`, `can`, `canAny`, `canOpenAdmin` | `roles.ts` | foundations (change by agreement) |
| `Tenant`, `User`, `tenantScope`, demo tenant/user ids | `tenant.ts` | A |
| `Session`, `SessionInfo`, `requirePermission`, `toErrorResponse`, error classes | `session.ts` | A |
| `getSession`, `requireSession`, `sessionInfo` (placeholder inside) | `getSession.ts` | A replaces the internals |
| `AuditEvent`, `recordAudit` | `audit.ts`, `db.ts` | A (reads); everyone writes |
| `Integration`, `PublicIntegration`, `toPublicIntegration` | `integrations.ts` | B |
| `Freshness`, `freshnessStatus`, `formatUpdated`, `describeFreshness` | `freshness.ts` | B (everyone displays) |
| `ValueOrigin`, `originMark` | `origin.ts` | shared |
| `Incident`, lifecycle | `incidents.ts` | C |
| `WorkOrder`, `WorkOrderUpdate`, `NewWorkOrder`, `MaintenanceConnector` | `workOrders.ts` | C |
| `Money`, `Tariff`, `CostAssumption`, `formatMoney` | `money.ts` | D |
| Schema statements, `ensurePlatformSchema` | `schema.ts`, `db.ts` | foundations |

A contract may be **extended** by the team that owns it (new optional fields, new
helpers). Renaming or removing a field needs the agreement of the teams that use it.

### How a feature uses it

```ts
// a route handler
import { getSession, requirePermission, tenantScope, recordAudit, ensurePlatformSchema, toErrorResponse } from '@/lib/platform/server';

export async function POST(request: NextRequest) {
  try {
    const session = requirePermission(await getSession(request), 'incidents.manage');
    const scope = tenantScope(session);
    await ensurePlatformSchema();
    // … WHERE tenant_id = ${scope.tenantId} …
    await recordAudit({ session, action: 'incident.close', target: { type: 'incident', id }, buildingId });
    return Response.json({ … });
  } catch (err) {
    return toErrorResponse(err) ?? Response.json({ error: 'Failed' }, { status: 500 });
  }
}
```

```tsx
// a client component
const { can } = useSession();           // from '@/lib/platform/client'
{can('workorders.dispatch') && <DispatchButton />}
```

```tsx
// a server component / page
const session = await getSession(await cookies());   // cookies from 'next/headers'
```

Rules:

- **Never test a role name** in a feature (`role === 'admin'`). Ask `can(role, action)`; add an action to the matrix if one is missing.
- Hiding a control in the browser is a convenience. **The server checks again** with `requirePermission`.
- **Every query on tenant data binds `scope.tenantId`.** A row of another tenant is reported as "not found" (`TenantMismatchError`, 404).
- **Every state change is audited** with `recordAudit`. It never throws; if the database is unavailable it logs a warning and the action still succeeds.
- **A secret never leaves the server.** API responses carry `PublicIntegration` (`hasSecret: true|false`), never `secretRef`, never a credential. A user object never carries the password hash.
- **Every value from a feed carries a `Freshness`** and is shown with how old it is ("updated 3 min ago"); `late` and `stale` are marked.
- **A dollar figure is always a `Money` range** with its `basis`, never a single bare number.

### Sign-in (decided)

Our own: email + password, hashed with `node:crypto` scrypt; an opaque random
token in the `dt_session` cookie, stored only as a hash in `sessions`. No
outside identity service and no new dependency. Single sign-on can be added
later as another way to create a `sessions` row (`users.auth_provider`,
`users.external_subject` are already there) — `getSession` and its call sites
do not change.

This is built: see [IDENTITY.md](IDENTITY.md) — the request gate, `guarded`
for route handlers, the tenant scope, the demo personas, and how a unit test
or an e2e spec gets a signed-in caller. `getSession()` answers with the
built-in demo administrator only in a development or test process that has no
database (the unit tests); everywhere else no valid session means `null`.

## 3. Permission matrix

Source of truth: `PERMISSIONS` in `src/lib/platform/roles.ts` (pinned by `tests/platform.test.ts`).

| Action | admin | manager | operator | technician | owner | viewer |
|---|:-:|:-:|:-:|:-:|:-:|:-:|
| `view` — buildings, 3D, dashboard, alerts, incidents, work orders | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| `alerts.act` — acknowledge, note, resolve alerts | ✓ | ✓ | ✓ | ✓ | – | – |
| `incidents.manage` — open, edit, close incidents | ✓ | ✓ | ✓ | – | – | – |
| `workorders.dispatch` — send a new work order | ✓ | ✓ | ✓ | – | – | – |
| `workorders.update` — notes, ETA, status, photos, hours | ✓ | ✓ | ✓ | ✓ ¹ | – | – |
| `financials.view` — dollar figures | ✓ | ✓ | ✓ | – | ✓ | – |
| `whatif.run` — "what if" analysis (read-only) | ✓ | ✓ | ✓ | – | ✓ | – |
| `simulator.run` — inject test faults | ✓ | – | ✓ | – | – | – |
| `audit.view` — read the audit trail | ✓ | ✓ | – | – | ✓ | – |
| `buildings.edit` — building editor | ✓ | – | – | – | – | – |
| `integrations.manage` — data sources, credentials | ✓ | – | – | – | – | – |
| `costs.edit` — tariffs and assumptions | ✓ | – | – | – | – | – |
| `users.manage` — users and roles | ✓ | – | – | – | – | – |

¹ A technician updates only work orders **assigned to them** — a row-level rule the
work order feature enforces on top of the action (`WorkOrder.assignee.userId === session.user.id`).

Roles: `admin` (administrator), `manager` (property manager), `operator` (control
room), `technician`, `owner` (building owner / asset manager, read-only with
money), `viewer`. The Admin area opens for a role that holds any of
`users.manage`, `integrations.manage`, `costs.edit` — today only `admin`.

The three demo personas (seeded by team A): **Admin** → `admin`, **Property
manager** → `manager`, **Technician** → `technician`.

## 4. Database

All in `src/lib/platform/schema.ts`; applied by `ensurePlatformSchema()` (app,
lazily, once per server instance) and by `npm run db:migrate` /
`scripts/seed.ts` (scripts). **It runs against the production database on first
use**, so it is:

- **additive only** — `CREATE TABLE IF NOT EXISTS`, `CREATE INDEX IF NOT EXISTS`, `ADD COLUMN IF NOT EXISTS`, seed rows with `ON CONFLICT DO NOTHING`; never drop, rename, retype, update or delete;
- **cheap** — a new column on an existing table is `NOT NULL DEFAULT <constant>`, which Postgres records in the catalogue without rewriting the table, and the `ALTER` is skipped entirely once the column exists; the whole list runs in one transaction (one round trip) under `lock_timeout = 3s`, so it gives up rather than queue behind a long query, and is retried on a later request;
- **nearly free once applied** — a fingerprint of the statement list is stored in `platform_meta`; a cold start then costs one small `SELECT`.

Existing queries are unchanged. `tenant_id` defaults to the demo tenant
(`'tenant-demo'`) on `buildings`, `alerts`, `alert_actions`, `real_sensors`;
team A adds the tenant filters. `floors`, `sensors`, `system_nodes`,
`system_pipes` are owned through `building_id`. **`sensor_readings` is left
alone on purpose**: it is the one large, hot table (a TimescaleDB hypertable);
its tenant is derived through sensor → building.

| Table | Columns |
|---|---|
| `tenants` | `id` PK, `name`, `slug` UNIQUE, `created_at` |
| `users` | `id` PK, `tenant_id` → tenants, `email` (unique on `lower(email)`), `name`, `role` ='viewer', `status` ='active', `password_hash` NULL, `auth_provider` ='password', `external_subject` NULL, `created_at`, `updated_at`, `last_login_at` NULL |
| `sessions` | `id` PK, `token_hash` UNIQUE, `user_id` → users (cascade), `tenant_id` → tenants, `created_at`, `expires_at`, `last_seen_at`, `revoked_at` NULL, `ip` NULL, `user_agent` NULL |
| `audit_events` | `id` PK, `tenant_id`, `at`, `actor_user_id` NULL, `actor_label`, `actor_role` NULL, `action`, `target_type`, `target_id` NULL, `building_id` NULL, `detail` JSONB ='{}', `ip` NULL |
| `incidents` | `id` PK, `tenant_id` → tenants, `building_id`, `scope` ='', `title`, `summary` NULL, `severity`, `status` ='open', `affected_sensor_ids` JSONB ='[]', `affected_equipment_ids` JSONB ='[]', `cost_estimate` JSONB NULL (a `Money`), `work_order_id` NULL, `opened_at`, `updated_at`, `closed_at` NULL |
| `incident_alerts` | `incident_id` → incidents (cascade), `building_id`, `scope` ='', `alert_id`, `added_at`; PK (`incident_id`, `alert_id`) |
| `work_orders` | `id` PK, `tenant_id` → tenants, `building_id`, `incident_id` NULL, `external_system`, `external_id` NULL, `external_url` NULL, `title`, `description` ='', `priority` ='normal', `status` ='requested', `assignee_user_id` NULL, `assignee_name` NULL, `assignee_external_id` NULL, `eta` NULL, `labour_hours` NULL, `attachments` JSONB ='[]', `created_at`, `updated_at`, `completed_at` NULL, `synced_at` NULL; unique (`tenant_id`, `external_system`, `external_id`) where `external_id` is set. The incidents feature adds `follow_up` JSONB NULL ("needs another look", `WorkOrder.followUp`) |
| `work_order_notes` | `id` PK, `work_order_id` → work_orders (cascade), `tenant_id`, `author`, `author_user_id` NULL, `body`, `source` ='twin', `external_id` NULL, `created_at`; unique (`work_order_id`, `external_id`) where set |
| `integrations` | `id` PK, `tenant_id` → tenants, `building_id` NULL, `kind`, `name`, `direction` ='read', `status` ='pending', `expected_cadence_seconds` NULL, `last_received_at` NULL, `last_error` JSONB NULL, `config` JSONB ='{}', `secret_ref` NULL, `created_at`, `updated_at` |
| `tariffs` | `id` PK, `tenant_id` → tenants, `building_id` NULL, `kind`, `name`, `rate`, `unit`, `currency` ='USD', `structure` JSONB ='{}', `origin` ='configured', `source` NULL, `effective_from` NULL, `effective_to` NULL, `updated_at` |
| `cost_assumptions` | `id` PK, `tenant_id` → tenants, `building_id` NULL, `key`, `label`, `value`, `low`, `high`, `unit`, `origin` ='configured', `source` NULL, `notes` NULL, `updated_at`; unique (`tenant_id`, `key`, `coalesce(building_id,'')`) |
| `platform_meta` | `key` PK, `value`, `updated_at` — bookkeeping |
| existing `buildings`, `alerts`, `alert_actions`, `real_sensors` | + `tenant_id` TEXT NOT NULL DEFAULT `'tenant-demo'` |

Ids are `TEXT` (the app generates UUIDs); times are `TIMESTAMPTZ`. `building_id`
has no foreign key anywhere: a building can be a bundled config that is not in
the database. Seeded rows: tenant `tenant-demo` ("Demo") and user
`user-demo-admin` (role `admin`, **no password hash — it cannot sign in**).

**A team that needs more tables or columns** keeps the statements in its own
directory and applies them with the same machinery and the same rules:

```ts
import { createSchemaEnsurer, ensurePlatformSchema } from '@/lib/platform/server';
const DDL = [`CREATE TABLE IF NOT EXISTS point_mappings ( … )`, `ALTER TABLE integrations ADD COLUMN IF NOT EXISTS … `];
export const ensureIntegrationTables = createSchemaEnsurer('integrations', DDL, ensurePlatformSchema);
```

Do not edit `schema.ts` for a feature — that is the file five teams would collide in.

## 5. File ownership

Features live in the owning team's directories. Nobody edits another team's directory.

| Team | Owns |
|---|---|
| **A — Identity** | `src/lib/auth/`, `src/app/(auth)/` or `src/app/login/`, `src/app/admin/users/`, `src/app/api/auth/`, `src/app/api/users/`, `src/app/api/audit/`, `src/components/auth/`, `src/proxy.ts` (if a request gate is needed), `tests/auth*.test.ts`, `e2e/auth*.spec.ts`; the internals of `src/lib/platform/getSession.ts` and `src/app/api/session/route.ts`; adding tenant filters to existing queries (`src/lib/dbQueries.ts`, `src/lib/monitoring/pgStore.ts`, `seriesProvider.ts`) |
| **B — Integrations** | `src/lib/integrations/`, `src/app/admin/integrations/`, `src/app/api/integrations/`, `src/components/integrations/` (including the freshness badge component), `tests/integrations*.test.ts`, `e2e/integrations*.spec.ts`; moving `src/lib/realworld/` feeds under it |
| **C — Incidents & handoff** | `src/lib/incidents/`, `src/lib/maintenance/` (connector implementations and the mock system), `src/app/incidents/`, `src/app/tech/`, `src/app/api/incidents/`, `src/app/api/workorders/`, `src/app/api/mock-maintenance/`, `src/components/incidents/`, `tests/incidents*.test.ts`, `tests/maintenance*.test.ts`, `e2e/incidents*.spec.ts` |
| **D — Dollars** | `src/lib/costing/`, `src/app/admin/costs/`, `src/app/api/costs/`, `src/components/costing/`, `tests/costing*.test.ts`, `e2e/costs*.spec.ts` |
| **E — 3D fault view** | `src/components/scene/fault*` (e.g. `src/components/scene/fault/`), `src/lib/faultview/`, `tests/faultview*.test.ts`, `e2e/fault-view*.spec.ts` |
| **Foundations** | `src/lib/platform/`, `src/app/admin/layout.tsx`, `page.tsx`, `sections.ts`, `AdminTabs.tsx`, `ComingSoon.tsx`, `scripts/migrate-platform.ts`, `scripts/team-db.sh`, `docker-compose.dev.yml`, `playwright.config.ts`, `docs/PLATFORM.md`, `docs/PARALLEL_DEV.md` |

### Shared files

`src/components/Nav.tsx`, `README.md`, `src/app/layout.tsx`, `src/app/page.tsx`
(3D view), `src/app/dashboard/page.tsx`, `src/app/alerts/page.tsx`,
`src/components/monitoring/*`, `src/components/predict/*`,
`src/components/whatif/*`, `package.json`, `src/lib/platform/*`.

**Rule: a shared file gets only small additive edits — one import and one mount
point.** The feature itself (component, hook, logic, styles) lives in the team's
own directory. For example, to show a dollar range on an alert card, team D adds
`import AlertCost from '@/components/costing/AlertCost'` and one
`<AlertCost alert={alert} />` line; it does not restructure the card.

- **Nav**: there is one `Admin` entry, guarded by `canOpenAdmin(role)`. The three admin teams do **not** touch `Nav.tsx` or the admin layout: a section is one entry in `src/app/admin/sections.ts` (Users, Integrations, Costs & tariffs are already there) and a page under `src/app/admin/<section>/`, which starts as a "coming soon" placeholder the owning team replaces. A team that needs a top-level entry (C: Incidents) adds one line to the `links` array, placed before `Buildings` or after `Admin` — an e2e test pins `Buildings` directly after `What if`.
- **README**: each team appends its own section at the end; no edits to existing sections.
- **package.json**: no new dependencies without asking; a new script is one line.
- **Existing tests and e2e specs are not changed.** New tests go in new files.
- If two teams need the same new helper, it goes in `src/lib/platform/` through whoever is integrating — say so rather than writing it twice.

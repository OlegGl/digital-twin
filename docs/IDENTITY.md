# Identity: sign-in, tenants, roles, audit

Team A's part of the platform layer ([PLATFORM.md](PLATFORM.md)). Code: `src/lib/auth/`,
`src/proxy.ts`, `src/app/login`, `src/app/account`, `src/app/api/auth`, `src/app/api/users`,
`src/app/api/audit`, `src/app/api/simulator`, `src/app/admin/users`, `src/app/admin/audit`,
`src/components/auth/`.

## How sign-in works

- **Our own.** Email + password. Passwords are hashed with `node:crypto` scrypt
  (N = 2¹⁵, r = 8, p = 1, a 16-byte random salt per password, compared with
  `timingSafeEqual`; the parameters are stored with the hash, and a hash made
  with weaker ones is replaced at the next sign-in). No outside identity service,
  no new dependency.
- **Session.** A 256-bit random token in the `dt_session` cookie — `HttpOnly`,
  `SameSite=Lax`, `Path=/`, and `Secure` (always in production; left off only for
  plain-http local development, where a browser would not send it back). Only the
  token's SHA-256 is stored, in `sessions.token_hash`.
- **Expiry.** A session ends 24 hours after it was last used and at the latest
  30 days after sign-in. Use extends it (written at most once per 5 minutes per
  session, not on every request).
- **Sign-out** marks the session revoked in the database and clears the cookie.
  Disabling a user and resetting a password end that user's sessions.
- **Rate limiting.** Failed sign-ins are counted in Postgres (`login_attempts`):
  5 per email address or 20 per client address within 15 minutes, then `429`
  with `Retry-After`. Every wrong combination gets the same message and costs
  the same time.
- **Single sign-on later**: one more way to create a `sessions` row for a user
  found by `users.auth_provider` + `external_subject`. `getSession` and its call
  sites do not change.

| Endpoint | |
|---|---|
| `POST /api/auth/login` `{ email, password }` | → `SessionInfo` + cookie · `401` · `429` |
| `POST /api/auth/demo` `{ persona }` | one-click demo sign-in (below) · `404` when switched off |
| `POST /api/auth/logout` | revokes, clears the cookie; always `200` |
| `POST /api/auth/password` `{ current, next }` | change your own password |
| `GET /api/session` | `{ session, permissions }`; `session: null` when signed out (never `401`) |
| `GET/POST /api/users`, `PATCH/POST /api/users/[id]` | user administration — `users.manage` |
| `GET /api/audit?action=&search=&from=&to=&before=&limit=` | the audit trail — `audit.view` |
| `POST /api/simulator` `{ simulation }` | registers started / stopped test faults — `simulator.run` |
| `DELETE /api/simulator` | "Reset all": removes the simulated incidents of this browser's runs and their test work orders — `simulator.run` |

`/login` opened **while signed in** shows who is signed in, with *Continue* (on to
`next`) and *Sign out / switch account*; the demo persona buttons then read
"Switch to demo …" and switch directly (the current session is revoked on the
server, then the chosen persona is signed in). Demo sessions also get a *Switch
demo account* entry in the account menu.

Environment: nothing new is required. `AUTH_DEMO_SIGNIN=off` switches the demo
personas' one-click sign-in off (the buttons disappear, the endpoint answers `404`).

## The request gate (`src/proxy.ts`)

Next.js 16 calls middleware a *proxy*. It runs before every page and API route:

- no valid session, a page → redirect to `/login?next=<where you were going>`;
- no valid session, an API (`/api/*`, or a `.json` file) → `401` `{ error, code: "not-signed-in" }`;
- the session store does not answer → `503` for an API, the sign-in page otherwise.

Exempt: `/login`, `/api/auth/*`, `/api/session`, **`POST /api/ingest*`**
(machine-to-machine; it keeps its own API-key check), `/_next/*` and the images
at the site root. The decision is the pure function `decideGate` in
`src/lib/auth/gate.ts` (unit-tested).

The gate only establishes *that* someone is signed in. What they may do is
checked by the handler — see below — and that check always reads the database.
(The gate may reuse a session it has just checked for up to 5 seconds on the
same server instance, because it runs in front of every request.)

## Checking permissions in a route

Export the handler through `guarded`:

```ts
import { currentSession, currentTenantScope, guarded } from '@/lib/auth/route';

export const POST = guarded('incidents.manage', async (request: NextRequest) => {
  const session = currentSession();          // the caller
  const scope = currentTenantScope();        // … WHERE tenant_id = ${scope.tenantId}
  …
});
```

`guarded` answers `401` / `403` as JSON, and runs the handler with the caller's
tenant as the *current scope*. The contract from PLATFORM.md —
`requirePermission(await getSession(request), action)` inside a `try` with
`toErrorResponse` — keeps working unchanged; `guarded` is the same check plus
the tenant scope.

Pages: wrap a layout or page in `<RequirePermission action="…" what="…">`
(`src/components/auth/RequirePermission.tsx`); it renders the "No access" page
for a role without the permission. Client components keep using
`useSession().can(action)` to hide controls.

## Tenants

Every query on `buildings`, `alerts`, `alert_actions` and `real_sensors` is
filtered by tenant (`src/lib/dbQueries.ts`, `src/lib/monitoring/pgStore.ts`,
`seriesProvider.ts`). The tenant comes from the current scope
(`currentTenantId()`, set by `guarded`); the functions in `dbQueries.ts` also
accept it as an explicit last argument. Outside of a guarded handler — a
script, a unit test — the scope is the **demo tenant**: forgetting to set a
scope can show the public demo's data, never another organisation's.

- A building of another tenant is "not found" — reading, saving and deleting alike.
- The bundled buildings (`public/buildings`) belong to the demo tenant only.
- `monitoring` (`src/lib/monitoring/service.ts`) is one service per tenant, so
  its in-memory series cache is never shared.
- `sensor_readings` has no tenant column (see PLATFORM.md); a sensor is reached
  through its building, which is tenant-checked.

There is no screen for creating tenants yet: all users are created in the
tenant of the administrator who adds them.

## Demo personas

Seeded idempotently in the demo tenant by `npm run db:seed` /
`npm run db:migrate:auth`, and by the app itself on first use (so production
needs no manual step):

| Persona | User id | Role |
|---|---|---|
| Admin | `user-demo-admin` | `admin` |
| Property manager | `user-demo-manager` | `manager` |
| Technician | `user-demo-technician` | `technician` |

They have **no password** — the email + password form can never sign them in —
and are reached only through the three "Sign in as demo …" buttons on `/login`
(`POST /api/auth/demo`), which produce a session for exactly these three rows
and nothing else. They cannot be edited, disabled, given a password or signed out
from Admin → Users, so one visitor of the public demo cannot lock out the next.
Their sessions carry `demo: true`.

### What each persona sees

| | Admin | Property manager | Technician |
|---|:-:|:-:|:-:|
| 3D view, Dashboard, Alerts, Buildings list | ✓ | ✓ | ✓ |
| My work (assigned work orders — the incidents feature) | – | – | ✓ |
| Acknowledge / note / resolve alerts | ✓ | ✓ | ✓ |
| Simulation (nav entry, page, "What if this fails?" link) | ✓ | ✓ | – ("No access") |
| Fault simulator (button on Alerts) | ✓ | – | – |
| Building editor, New / Import / Edit / Delete | ✓ | – | – ("No access") |
| Admin (nav entry and area) | ✓ | – | – ("Administrators only") |
| Admin → Users, Admin → Audit log | ✓ | – ¹ | – |

¹ A property manager holds `audit.view` and can read `GET /api/audit`, but the
Admin area only opens for a role that can manage users, integrations or costs
(`canOpenAdmin`, pinned by a test) — so there is no audit *page* for that role yet.

### The fault simulator and other roles

The simulator's state lives in a browser cookie (`dt_sim`). Starting and
stopping a fault needs `simulator.run`: the simulator reports each change to
`POST /api/simulator`, which records the run and writes the audit trail. For a
role **without** the permission the server ignores every run in the cookie
that was not registered that way — on `/api/alerts` and equally on the incident,
work order, cost and fault-focus routes (`filterSimulation`; those routes run
their work inside `runWithSession`, so the monitoring service and the building
lookup underneath are bound to the caller's organisation). So a technician sees the test faults an
administrator started in the same browser (sign out, sign in as the
technician), and cannot create their own by editing the cookie.

## Audit

`recordAudit` is called for: `session.login`, `session.logout`,
`session.login_failed`, `session.login_blocked`, `user.create`, `user.update`,
`user.role_change`, `user.disable`, `user.enable`, `user.password_reset`,
`user.password_change`, `user.sessions_revoke`, `alert.acknowledge|note|resolve|reopen`,
`building.create|update|delete`, `simulator.start`, `simulator.stop`,
`simulator.test_data_clear` ("Reset all" removing simulated incidents and their test
work orders), `simulator.test_data_purge` (the same, by retention).
An alert action also stores the acting user's id (`alert_actions.actor_user_id`)
beside the name typed in "Your name"; that box defaults to the signed-in user's
display name, and a name typed there is remembered per user.
A failed sign-in on an address that belongs to nobody is stored under the
tenant id `system`, which no organisation can read. Passwords and tokens are
never written.

## Tests

- Unit (no database): `tests/auth-*.test.ts`. A test that needs a signed-in caller:

  ```ts
  import { installTestAuth } from '@/lib/auth/testing';

  const t = installTestAuth();                    // beforeEach — identity on an in-memory store
  afterEach(() => t.uninstall());

  const res = await POST(new NextRequest(url, { method: 'POST', headers: await t.headersFor('technician'), body }));
  expect(res.status).toBe(403);
  // t.headersFor('manager') · t.headersFor('viewer') · t.headersFor('admin', 'tenant-other') · t.signInAs(role) · t.audit
  ```

  **Without** `installTestAuth()` a unit test has no database and so no sign-in:
  `getSession()` is the built-in demo administrator, as before, and a handler
  called directly behaves as it always did. (That fallback exists only when
  there is no `DATABASE_URL` and `NODE_ENV` is not `production`.)
- Against real Postgres (opt-in): `AUTH_DB_TESTS=1 DATABASE_URL=… NEON_LOCAL_PROXY=… npx vitest run tests/auth-tenant-db.test.ts`.
- End to end: `e2e/global-setup.ts` signs in once as the demo Admin and saves
  the cookie to `e2e/.auth/admin.json`; `playwright.config.ts` loads it as
  `storageState`, so every spec starts signed in as Admin. A spec that needs
  another persona starts signed out and clicks a demo button:

  ```ts
  test.use({ storageState: { cookies: [], origins: [] } });
  await page.goto('/login');
  await page.getByTestId('demo-signin-technician').click();
  ```

- A script or `curl`: `curl -c jar -X POST -H 'content-type: application/json' -d '{"persona":"manager"}' $BASE/api/auth/demo`, then `-b jar`.

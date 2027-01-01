# Parallel development

Several teams work at once, each in its **own git worktree** with its **own
database** and its **own ports**, so their dev servers and test runs do not
interfere.

## Ports and databases

| Team | Worktree | Branch | Compose project | Postgres | Neon proxy | `E2E_PORT` |
|---|---|---|---|---|---|---|
| (default) | `digital-twin` | — | `digital-twin` | 5439 | 4444 | 3111 |
| a — Identity | `../digital-twin-a` | `feat/identity` | `dt-a` | 5441 | 4451 | 3121 |
| b — Integrations | `../digital-twin-b` | `feat/integrations` | `dt-b` | 5442 | 4452 | 3122 |
| c — Incidents | `../digital-twin-c` | `feat/incidents` | `dt-c` | 5443 | 4453 | 3123 |
| d — Dollars | `../digital-twin-d` | `feat/dollars` | `dt-d` | 5444 | 4454 | 3124 |
| e — 3D fault view | `../digital-twin-e` | `feat/fault-view` | `dt-e` | 5445 | 4455 | 3125 |

Environment per team (`.env.local` in the worktree; `E2E_PORT` in the shell):

| Team | `DATABASE_URL` | `NEON_LOCAL_PROXY` | `E2E_PORT` |
|---|---|---|---|
| a | `postgres://postgres:postgres@db.localtest.me:5441/main` | `db.localtest.me:4451` | `3121` |
| b | `postgres://postgres:postgres@db.localtest.me:5442/main` | `db.localtest.me:4452` | `3122` |
| c | `postgres://postgres:postgres@db.localtest.me:5443/main` | `db.localtest.me:4453` | `3123` |
| d | `postgres://postgres:postgres@db.localtest.me:5444/main` | `db.localtest.me:4454` | `3124` |
| e | `postgres://postgres:postgres@db.localtest.me:5445/main` | `db.localtest.me:4455` | `3125` |

Plus `INGEST_API_KEY=dev-key` in every `.env.local`. These are local Docker
databases with throwaway credentials. **Never put a production `DATABASE_URL`
in a worktree.**

## Set up a team worktree (team `a` shown)

From the main checkout:

```bash
git fetch origin
git worktree add ../digital-twin-a -b feat/identity master
cd ../digital-twin-a

npm ci                              # its own node_modules — see "Gotchas"
scripts/team-db.sh a up             # Postgres + proxy, project dt-a, ports 5441 / 4451 — returns once Postgres accepts
                                    # connections and the proxy answers a query (it restarts the proxy once if not)
scripts/team-db.sh a write-env      # writes .env.local (refuses to overwrite one)
npm run db:seed                     # tables, the building, the platform schema
export E2E_PORT=3121
```

## Work

```bash
npm run dev -- -p 3121              # dev server on the team's port
npx tsc --noEmit
npx eslint src
npx vitest run                      # unit tests — need no database
npx playwright test                 # e2e — starts (or reuses) next dev on $E2E_PORT, uses the team's database
npx playwright test e2e/baseline.spec.ts
npx next build
```

`scripts/team-db.sh a env` prints the environment again; `scripts/team-db.sh a status`
shows the containers. `npm run db:migrate` re-applies the platform schema (idempotent).

Branches are cut from `master` and merged back to `master` by pull request.
**`master` deploys to production automatically**, so anything that touches the
database must follow the additive-only rules in [PLATFORM.md](PLATFORM.md) §4.
Rebase on `master` often (`git fetch origin && git rebase origin/master`) — the
other teams are merging too; after a rebase that changed `package-lock.json`,
run `npm ci` again.

## Tear down

```bash
# stop the dev server first (Ctrl-C, or the process on the team's port)
scripts/team-db.sh a down           # removes the team's containers and data
cd ../digital-twin
git worktree remove ../digital-twin-a      # after the branch is merged or pushed
```

Stop only what you started: `scripts/team-db.sh <team> down` touches only
project `dt-<team>`. The default database (`npm run db:up`, project
`digital-twin`) belongs to the main checkout.

## Gotchas

- **One `next dev` per directory.** Next 16 refuses to start a second dev server in the same directory (it holds a lock in `.next`). Separate worktrees are separate directories, so each team can run its own — on its own port.
- **Each worktree needs its own `npm ci`.** Do not symlink `node_modules` from the main checkout: `next build` then fails (Turbopack: the path "points out of the filesystem root"). A real install per worktree takes a minute and avoids it.
- **`.env.local` is not shared** between worktrees (it is git-ignored), which is what keeps the databases apart. Next reads it from the worktree; a variable already set in the shell wins over the file, so do not export `DATABASE_URL` in a shell you reuse across teams.
- **Playwright reuses a running server** on `$E2E_PORT`. If you changed `.env.local`, restart that dev server, or the tests run against the old database.
- **`E2E_PORT` unset means 3111**, the main checkout's port — always export the team's value in a worktree, or two test runs will share one server.
- **Docker project names** come from `-p dt-<team>` in `scripts/team-db.sh`. Running `docker compose -f docker-compose.dev.yml up` by hand in a worktree would use the default ports (5439 / 4444) and collide with the main checkout.
- **The 3D e2e tests are heavy** (software WebGL, 3 workers). Five teams running the full e2e suite at the same moment on one laptop will be slow and can time out; run single specs while developing and the full suite before a pull request.
- **Simulator state is per browser** (a cookie) and alert history is per database, so parallel runs against separate databases do not see each other's alerts.

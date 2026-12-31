#!/usr/bin/env bash
# An isolated local database (Postgres + Neon protocol proxy) per parallel team,
# so several worktrees can run tests at once. See docs/PARALLEL_DEV.md.
#
#   scripts/team-db.sh <team> up        start the pair (compose project dt-<team>)
#   scripts/team-db.sh <team> env       print the .env.local lines + E2E_PORT for this team
#   scripts/team-db.sh <team> write-env write those lines to ./.env.local (refuses to overwrite)
#   scripts/team-db.sh <team> status    show the containers
#   scripts/team-db.sh <team> down      stop and remove the pair and its data
#
# <team> is a..e. Ports: Postgres 5440+n, proxy 4450+n, e2e dev server 3120+n (a=1 … e=5).
set -euo pipefail

team="${1:-}"
cmd="${2:-}"
case "$team" in
  a) n=1 ;; b) n=2 ;; c) n=3 ;; d) n=4 ;; e) n=5 ;;
  *) echo "usage: $0 <a|b|c|d|e> <up|env|write-env|status|down>" >&2; exit 2 ;;
esac

pg_port=$((5440 + n))
proxy_port=$((4450 + n))
e2e_port=$((3120 + n))
project="dt-$team"
here="$(cd "$(dirname "$0")/.." && pwd)"
compose=(docker compose -p "$project" -f "$here/docker-compose.dev.yml")

env_lines() {
  cat <<EOT
DATABASE_URL=postgres://postgres:postgres@db.localtest.me:$pg_port/main
NEON_LOCAL_PROXY=db.localtest.me:$proxy_port
INGEST_API_KEY=dev-key
EOT
}

case "$cmd" in
  up)
    DT_PG_PORT=$pg_port DT_PROXY_PORT=$proxy_port "${compose[@]}" up -d --wait
    echo "Team $team database is up: Postgres 127.0.0.1:$pg_port, proxy 127.0.0.1:$proxy_port (project $project)"
    ;;
  env)
    echo "# .env.local for team $team"
    env_lines
    echo "# shell, for Playwright:"
    echo "export E2E_PORT=$e2e_port"
    ;;
  write-env)
    if [ -e .env.local ]; then echo ".env.local already exists here — not overwriting" >&2; exit 1; fi
    env_lines > .env.local
    echo "Wrote .env.local for team $team. For Playwright: export E2E_PORT=$e2e_port"
    ;;
  status)
    DT_PG_PORT=$pg_port DT_PROXY_PORT=$proxy_port "${compose[@]}" ps
    ;;
  down)
    DT_PG_PORT=$pg_port DT_PROXY_PORT=$proxy_port "${compose[@]}" down -v
    ;;
  *)
    echo "usage: $0 <a|b|c|d|e> <up|env|write-env|status|down>" >&2; exit 2 ;;
esac

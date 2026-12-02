#!/usr/bin/env bash
# End-to-end test: starts the docker compose stack (Postgres, Redis, the API), runs test/e2e/*.e2e.test.ts against
# it, and takes the stack down again, volumes included. Needs Docker and `npm ci` done.
#
#   bash test/e2e.sh            # or: npm run e2e
#   KEEP_STACK=1 bash test/e2e.sh   # leave the stack running afterwards
set -euo pipefail
cd "$(dirname "$0")/.."

# A token for this run only, unless .env or the environment gives one.
if [[ -z "${ADMIN_TOKEN:-}" && -f .env ]]; then
  ADMIN_TOKEN="$(sed -n 's/^ADMIN_TOKEN=//p' .env | tail -1)"
fi
if [[ -z "${ADMIN_TOKEN:-}" || "${ADMIN_TOKEN}" == replace-with-* ]]; then
  ADMIN_TOKEN="e2e-$(openssl rand -hex 16)"
fi
export ADMIN_TOKEN
export API_PORT="${API_PORT:-8080}"
export API_URL="${API_URL:-http://localhost:${API_PORT}}"

cleanup() {
  if [[ -z "${KEEP_STACK:-}" ]]; then
    docker compose down -v --remove-orphans >/dev/null 2>&1 || true
  fi
}
trap cleanup EXIT

docker compose up -d --build --wait
curl -fsS "${API_URL}/healthz"
echo

npx vitest run --config vitest.e2e.config.ts

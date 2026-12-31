#!/usr/bin/env bash
set -euo pipefail

# Runs the Public API (/v1) real-PostgreSQL isolation & concurrency suite against a
# disposable postgres:15 container bound to 127.0.0.1 with the core Worklenz schema
# and all pg-migrations. Never touches worklenz_db or .env credentials.

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
BACKEND_DIR="$(cd "${SCRIPT_DIR}/../.." && pwd)"
CONTAINER="worklenz_pubapi_iso_$$"
PORT="${TEST_PG_PORT:-55439}"
DB_URL="postgresql://postgres:testpass@127.0.0.1:${PORT}/worklenz_iso_test"

cleanup() {
  docker rm -f "$CONTAINER" >/dev/null 2>&1 || true
}
trap cleanup EXIT

docker run -d --name "$CONTAINER" \
  -p "127.0.0.1:${PORT}:5432" \
  -e POSTGRES_USER=postgres \
  -e POSTGRES_PASSWORD=testpass \
  -e POSTGRES_DB=worklenz_iso_test \
  -v "${BACKEND_DIR}/database/sql:/docker-entrypoint-initdb.d/sql:ro" \
  -v "${BACKEND_DIR}/database/00_init.sh:/docker-entrypoint-initdb.d/00_init.sh:ro" \
  postgres:15 >/dev/null

echo "Waiting for disposable Postgres schema initialization..."
for i in $(seq 1 90); do
  if docker exec "$CONTAINER" psql -U postgres -d worklenz_iso_test -tAc "SELECT 1 FROM public.worklenz_compose_fresh_install" 2>/dev/null | grep -q 1; then
    break
  fi
  if [ "$i" -eq 90 ]; then
    echo "Timed out waiting for schema init" >&2
    docker logs "$CONTAINER" | tail -n 40 >&2
    exit 1
  fi
  sleep 1
done

cd "$BACKEND_DIR"
DATABASE_URL="$DB_URL" WORKLENZ_DEPLOYMENT_MODE=cloud \
  node node_modules/node-pg-migrate/bin/node-pg-migrate.js up \
  --migrations-dir database/pg-migrations --no-check-order >/dev/null

# Cap memory where systemd allows it; CI containers and macOS run the tests directly.
RUN=()
if command -v flock >/dev/null && systemd-run --user --scope -q true 2>/dev/null; then
  RUN=(flock /tmp/worklenz-heavy.lock systemd-run --user --scope -p MemoryMax=4G -p MemorySwapMax=0)
fi

${RUN[@]+"${RUN[@]}"} env TEST_PUBLIC_API_DATABASE_URL="$DB_URL" TEST_MCP_RATE_DATABASE_URL="$DB_URL" \
  npx jest --runInBand src/tests/public-api-isolation-db.spec.ts src/tests/mcp-rate-limit-db.spec.ts

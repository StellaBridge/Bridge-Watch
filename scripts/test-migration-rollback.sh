#!/usr/bin/env bash
set -euo pipefail

# Automated migration up/down/up smoke check.
# Uses a temporary PostgreSQL container and knex via backend workspace.

CONTAINER_NAME="bridgewatch-migration-rollback-$$"
DB_PORT="${MIGRATION_TEST_DB_PORT:-55432}"
DB_NAME="${MIGRATION_TEST_DB_NAME:-bridge_watch_migration_test}"
DB_USER="${MIGRATION_TEST_DB_USER:-postgres}"
DB_PASSWORD="${MIGRATION_TEST_DB_PASSWORD:-postgres}"
USE_EXISTING_DB="${USE_EXISTING_DB:-0}"

cleanup() {
  if [ "$USE_EXISTING_DB" != "1" ]; then
    docker rm -f "$CONTAINER_NAME" >/dev/null 2>&1 || true
  fi
}
trap cleanup EXIT

if [ "$USE_EXISTING_DB" = "1" ]; then
  echo "Using existing PostgreSQL from environment (USE_EXISTING_DB=1)..."
  export DB_HOST="${DB_HOST:-127.0.0.1}"
  export DB_PORT="${DB_PORT:-5432}"
  export DB_NAME="${DB_NAME:-bridge_watch_test}"
  export DB_USER="${DB_USER:-postgres}"
  export DB_PASSWORD="${DB_PASSWORD:-postgres}"
  export NODE_ENV="${NODE_ENV:-test}"
else
  echo "Starting temporary PostgreSQL container..."
  docker run -d --rm \
    --name "$CONTAINER_NAME" \
    -e POSTGRES_DB="$DB_NAME" \
    -e POSTGRES_USER="$DB_USER" \
    -e POSTGRES_PASSWORD="$DB_PASSWORD" \
    -p "$DB_PORT:5432" \
    postgres:15-alpine >/dev/null

  echo "Waiting for PostgreSQL..."
  for i in $(seq 1 30); do
    if docker exec "$CONTAINER_NAME" pg_isready -U "$DB_USER" -d "$DB_NAME" >/dev/null 2>&1; then
      break
    fi
    sleep 1
    if [ "$i" -eq 30 ]; then
      echo "Postgres did not become ready" >&2
      exit 1
    fi
  done

  export DB_HOST=127.0.0.1
  export DB_PORT="$DB_PORT"
  export DB_NAME="$DB_NAME"
  export DB_USER="$DB_USER"
  export DB_PASSWORD="$DB_PASSWORD"
  export NODE_ENV=test
fi

echo "Running migrate:latest (1/3)..."
npm run db:migrate --workspace=backend

echo "Running migrate:rollback --all (2/3)..."
npm run db:rollback --workspace=backend -- --all

echo "Running migrate:latest (3/3)..."
npm run db:migrate --workspace=backend

echo "Migration rollback smoke check passed."

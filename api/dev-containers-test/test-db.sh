#!/usr/bin/env bash
# Brings up the database of the API specs and applies the migrations of the current source to it.
#   test-db.sh         start what is not running; migrate only when the migrations changed
#   test-db.sh reset   drop the data and start over
#   test-db.sh build   only build the migration image of the current source
# SKIP_BUILD=1 applies the image of the previous build instead of building it.

set -e

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
API_DIR="$(cd "$SCRIPT_DIR/.." && pwd)"
COMPOSE="docker compose -f $SCRIPT_DIR/docker-compose.test-db.yml"
STAMP="$API_DIR/.test-data/test-db.migrations"

build_image() {
  echo "[test-db] Building the migrations of the current source..."
  (
    cd "$API_DIR"
    npm run build:migration >/dev/null
    mkdir -p ./dist-migration/taskview
    cp -R ./src/migrations/taskview/* ./dist-migration/taskview
    node ./commands/copy-migration-files.js >/dev/null
    docker build -q -t taskview-api-tests/migration:local ./postgresql >/dev/null
  )
}

if [ "$1" = "build" ]; then
  build_image
  exit 0
fi

if [ "$1" = "reset" ]; then
  $COMPOSE --profile migrate down -v --remove-orphans
  rm -f "$STAMP"
  # files the specs stored for the projects of the dropped database: the new one reuses the same project ids
  rm -rf "$API_DIR/.test-data/files"
fi

REDIS="docker compose -f $SCRIPT_DIR/docker-compose.redis.yml"
MIGRATIONS="$(cd "$API_DIR/src/migrations" && find . -type f ! -path './__tests__/*' -exec shasum {} + | sort | shasum | cut -d' ' -f1)"

migrated() {
  [ -f "$STAMP" ] && [ "$(cat "$STAMP")" = "$MIGRATIONS" ] &&
    [ "$(docker exec taskview-api-tests-db-1 psql -U tvdbuser -d taskviewdb -At -c "SELECT to_regclass('tv_auth.users') IS NOT NULL" 2>/dev/null)" = "t" ]
}

if migrated && [ "$(docker exec dev-containers-test-redis-1 redis-cli ping 2>/dev/null)" = "PONG" ]; then
  exit 0
fi

$COMPOSE up -d --wait db >/dev/null 2>&1
$REDIS up -d --wait >/dev/null 2>&1

if migrated; then
  exit 0
fi

if [ "${SKIP_BUILD}" != "1" ]; then
  build_image
fi

echo "[test-db] Applying the migrations..."
$COMPOSE --profile migrate run --rm migration
$COMPOSE exec -T db psql -v ON_ERROR_STOP=1 -q -U tvdbuser -d taskviewdb < "$SCRIPT_DIR/test-db-seed.sql"

mkdir -p "$(dirname "$STAMP")"
echo "$MIGRATIONS" > "$STAMP"
echo "[test-db] Ready on localhost:15433"

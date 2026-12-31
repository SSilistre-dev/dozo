#!/usr/bin/env bash
# The fork's Postgres tests (every dozo-*.postgres.test.ts) on the branded stage, against a
# throwaway Postgres, once per session time zone. The local server's Postgres runs on the person's
# own machine, where it may take that machine's zone; fork SQL must give the same answer in every
# zone, so each run sets the database's TimeZone and the test process's TZ to it.
# Run it on a branded stage:
#   dozo/docker/build.sh stage && dozo/docker/build.sh brand && dozo/docker/postgres-tests.sh
# DOZO_PG_ZONES (default "UTC Europe/Istanbul America/Los_Angeles"), DOZO_STAGE_DIR, DOZO_NODE_IMAGE,
# DOZO_POSTGRES_IMAGE, DOZO_PG_STORE (volume name). Logs: <stage>/postgres-tests/. The pnpm store is kept in the volume
# dozo-postgres-tests-store. The database is always given, so a skipped test, a file that did not run
# and a run of zero tests all fail (test-verdict.mjs). Last line POSTGRES: PASS|FAIL. Exit 0, 2 failed, 64 usage.
set -euo pipefail

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ROOT="$(cd "$HERE/../.." && pwd)"
STAGE="${DOZO_STAGE_DIR:-$ROOT/dozo/.stage}"
case "$STAGE" in /*) ;; *) STAGE="$PWD/${STAGE#./}" ;; esac
NODE_IMAGE="${DOZO_NODE_IMAGE:-node:24.24-slim}"
PG_IMAGE="${DOZO_POSTGRES_IMAGE:-postgres:18-alpine}"
ZONES="${DOZO_PG_ZONES:-UTC Europe/Istanbul America/Los_Angeles}"
OUT="$STAGE/postgres-tests"
STORE="${DOZO_PG_STORE:-dozo-postgres-tests-store}"
RUN_ID="pgt-$$"
NET="dozo-$RUN_ID"
DB="dozo-$RUN_ID-db"
NODE="dozo-$RUN_ID-node"

die() { echo "[postgres] $1" >&2; echo "POSTGRES: FAIL ($1)"; exit 2; }
cleanup() {
  local rc=$?
  # Only what this run started, by name; -v takes the database's anonymous data volume with it.
  docker rm -fv "$NODE" "$DB" >/dev/null 2>&1 || true
  docker network rm "$NET" >/dev/null 2>&1 || true
  [ $rc -eq 0 ] || [ $rc -eq 64 ] || rc=2
  exit $rc
}
trap cleanup EXIT; trap 'exit 130' INT; trap 'exit 143' TERM

[ $# -eq 0 ] || { echo "usage: $0 (no arguments; DOZO_PG_ZONES, DOZO_STAGE_DIR, DOZO_NODE_IMAGE, DOZO_POSTGRES_IMAGE)" >&2; exit 64; }
command -v docker >/dev/null || die "docker not found"
[ -f "$STAGE/stage.complete" ] && [ -f "$STAGE/src/package.json" ] \
  || die "no branded stage: run dozo/docker/build.sh stage and dozo/docker/build.sh brand first"
files=$(cd "$STAGE/src" && find apps packages \( -name node_modules -prune \) -o -type f -name 'dozo-*.postgres.test.ts' -print | sort)
[ -n "$files" ] || die "no dozo-*.postgres.test.ts files on the stage"
# The expected count comes from the committed tree, not a number kept here: a file the stage lost
# would otherwise just not run.
n=$(printf '%s\n' "$files" | grep -c .)
list=$(git -C "$ROOT" ls-tree -r --name-only "${DOZO_STAGE_REF:-HEAD}" -- apps packages) || die "git ls-tree failed: the committed Postgres test files cannot be counted"
want=$(printf '%s\n' "$list" | grep -Ec '/dozo-[^/]*\.postgres\.test\.ts$' || true)
[ "$want" -ge 1 ] || die "the committed tree has no dozo-*.postgres.test.ts files"
[ "$n" -ge "$want" ] || die "$n Postgres test files on the stage, the committed tree has $want"

rm -rf "$OUT"; mkdir -p "$OUT"
docker network create "$NET" >/dev/null
# The server's own default stays UTC, as Docker's image sets it; each zone is set on its database.
docker run -d --rm --name "$DB" --network "$NET" --cpus 1 --memory 1g \
  -e POSTGRES_USER=postgres -e POSTGRES_PASSWORD=postgres -e POSTGRES_DB=rakazo \
  "$PG_IMAGE" postgres -c listen_addresses=127.0.0.1 -c fsync=off -c synchronous_commit=off -c full_page_writes=off >/dev/null

# Keep test connections on the pair's loopback. The two containers share only the network
# namespace and retain their separate memory and CPU limits. No database port is published.
# shellcheck disable=SC2016,SC2086  # the script is expanded by the container's shell
docker run --init --rm --name "$NODE" --network "container:$DB" --cpus 3 --memory 6g \
  -v "$STAGE/src:/src:ro" -v "$STORE:/store" -v "$OUT:/out" -v "$HERE/test-verdict.mjs:/verdict.mjs:ro" -e CI=1 -e DB=127.0.0.1 -e ZONES="$ZONES" \
  -e COREPACK_ENABLE_DOWNLOAD_PROMPT=0 -e COREPACK_HOME=/store/corepack -e OWNER="$(id -u):$(id -g)" \
  "$NODE_IMAGE" sh -c '
    set -e
    trap "chown -R \"\$OWNER\" /out" EXIT
    mkdir /w && (cd /src && tar -cf - --exclude=./node_modules .) | tar -C /w -xf - && cd /w
    corepack enable
    pnpm install --frozen-lockfile --store-dir /store/pnpm --loglevel=warn >/out/install.log 2>&1 \
      || { tail -20 /out/install.log; exit 3; }
    pnpm --filter @rakazo/db generate >/out/generate.log 2>&1 || { tail -20 /out/generate.log; exit 3; }
    owner="postgres://postgres:postgres@$DB:5432"
    app="postgres://rakazo_app:rakazo-test-runtime@$DB:5432"
    sql() { (cd packages/db && node -e "
      const { Client } = require(\"pg\");
      (async () => {
        for (let i = 0; ; i++) {
          const client = new Client({ connectionString: process.argv[1] });
          try { await client.connect(); await client.query(process.argv[2]); await client.end(); return; }
          catch (error) { await client.end().catch(() => {}); if (i >= 60) throw error; await new Promise((r) => setTimeout(r, 1000)); }
        }
      })().catch((error) => { console.error(String(error)); process.exit(1); });" "$1" "$2"); }
    sql "$owner/rakazo" "SELECT 1"
    DATABASE_MIGRATION_URL="$owner/rakazo" DATABASE_URL="$app/rakazo" pnpm db:migrate >/out/migrate.log 2>&1 \
      || { tail -20 /out/migrate.log; exit 3; }
    rc=0
    for zone in $ZONES; do
      name=$(printf %s "$zone" | tr -c "A-Za-z0-9" _ | tr A-Z a-z)
      sql "$owner/postgres" "CREATE DATABASE tz_$name TEMPLATE rakazo"
      # On every role, not the database: each file runs on its own copy of this one (as the
      # upstream harness does, so a test that changes a whole table never meets rows of another
      # file), and a copy does not keep the settings of its template.
      sql "$owner/postgres" "ALTER ROLE ALL SET timezone TO '\''$zone'\''"
      # A zone the sessions do not get would pass every test in UTC: check it as the tests connect.
      (cd packages/db && node -e "
        const { Client } = require(\"pg\");
        (async () => {
          const client = new Client({ connectionString: process.argv[1] });
          await client.connect();
          const { rows } = await client.query(\"SELECT current_setting('\''TimeZone'\'') AS zone\");
          await client.end();
          if (rows[0].zone !== process.argv[2]) throw new Error(\"sessions run in \" + rows[0].zone);
        })().catch((error) => { console.error(String(error)); process.exit(1); });" "$app/tz_$name" "$zone")
      echo "[postgres] >> $zone"
      if TZ="$zone" VERIFY_DATABASE=1 COPY_TEST_DATABASE=1 DATABASE_URL="$app/tz_$name" REALTIME_DATABASE_URL="$app/tz_$name" DATABASE_MIGRATION_URL="$owner/tz_$name" \
        node node_modules/vitest/vitest.mjs run --maxWorkers=3 --reporter=default \
        --reporter=json --outputFile.json="/out/$name.json" "$@" >"/out/$name.log" 2>&1; then
        :
      else rc=2; fi
      # Every file runs only with a database: a skipped or missing file, a file with no test, no
      # passing test or a failed test is red, and the first error line shows without colour codes
      # (test-verdict.mjs, tested offline by gate.sh olc).
      node /verdict.mjs postgres "/out/$name.json" "$zone" "$@" || {
        rc=2
        sed "s/\x1b\[[0-9;]*[A-Za-z]//g" "/out/$name.log" | grep -E "Error|FAIL|expected" | head -40 || true
      }
    done
    exit $rc' _ $files || die "a test failed or did not run (logs in $OUT)"
# shellcheck disable=SC2086 # ZONES is a space-separated list, one zone per word
echo "POSTGRES: PASS ($(printf '%s\n' "$files" | grep -c .) files in $(printf '%s ' $ZONES))"

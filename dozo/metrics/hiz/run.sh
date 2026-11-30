#!/usr/bin/env bash
# `make hiz`: repeatable speed measurement of the landing pages and the app, through one real
# Chromium in the Playwright image (the CDN refuses plain scripted requests). Lighthouse (mobile and
# desktop presets, HIZ_RUNS runs each) plus the timing of every RPC call. Read-only: the one
# sign-in goes through the real form with the trial account file (like make canli), mounted
# read-only and never printed.
# Output: dozo/.stage/hiz/<timestamp>/ (results.json, RAPOR.md). Last line "HIZ: OK" or
# "HIZ: FAIL (...)". Exit 0 ok, 2 anything else, 64 usage.
# Variables: HIZ_SITE_URL (default https://dozo.bot), HIZ_APP_URL (default https://app.dozo.bot),
# HIZ_RUNS (default 5), HIZ_ACCOUNT_FILE (default ~/.config/dozo/canli-hesap.json),
# DOZO_STACK_LOCK, DOZO_E2E_CPUS, DOZO_E2E_MEMORY. Details: dozo/metrics/hiz/README.md.
set -uo pipefail

HERE="$(cd "$(dirname "$0")" && pwd)"
REPO="$(cd "$HERE/../../.." && pwd)"
NAME="dozo-hiz-$$"
NODE_IMAGE="${DOZO_NODE_IMAGE:-node:24.22-slim}"

say() { printf 'hiz: %s\n' "$*" >&2; }
fail() { echo "HIZ: FAIL ($1)"; exit 2; }

[ "$#" -eq 0 ] || { say "no arguments; see dozo/metrics/hiz/README.md"; echo "HIZ: FAIL (kullanım)"; exit 64; }
case "${HIZ_RUNS:-5}" in ''|*[!0-9]*|0) say "HIZ_RUNS must be a positive number"; echo "HIZ: FAIL (kullanım)"; exit 64;; esac
for url in "${HIZ_SITE_URL:-https://dozo.bot}" "${HIZ_APP_URL:-https://app.dozo.bot}"; do
  case "$url" in https://*|http://*) ;; *) say "not an address: $url"; echo "HIZ: FAIL (kullanım)"; exit 64;; esac
done

# The machine's local-stack lock, as make canli: a stack coming up or down changes the host's
# network under the browser. Taken once; a caller that already holds it sets DOZO_HIZ_LOCKED=1.
LOCKFILE="${DOZO_STACK_LOCK:-/tmp/dozo-yigin.lock}"
if [ -z "${DOZO_HIZ_LOCKED:-}" ] && [ -e "$LOCKFILE" ] && command -v flock >/dev/null; then
  say "waiting for the local stack lock $LOCKFILE"
  DOZO_HIZ_LOCKED=1 exec flock -w 7200 "$LOCKFILE" "$0" "$@"
fi
command -v docker >/dev/null || fail "docker yok"

VERSION="$(sed -n 's/.*"@playwright\/test": "\([0-9.]*\)".*/\1/p' "$REPO/apps/web/package.json" | head -1)"
[ -n "$VERSION" ] || fail "Playwright sürümü okunamadı"
IMAGE="mcr.microsoft.com/playwright:v${VERSION}-noble"

# The trial account's file: mounted read-only when it exists, never read here, never printed.
ACCOUNT_FILE="${HIZ_ACCOUNT_FILE:-${HOME:-}/.config/dozo/canli-hesap.json}"
ACCOUNT=()
if [ -f "$ACCOUNT_FILE" ]; then
  ACCOUNT=(-v "$ACCOUNT_FILE:/run/hiz-hesap.json:ro" -e HIZ_ACCOUNT_FILE=/run/hiz-hesap.json)
else
  say "no trial account file; signed-in pages will not be measured"
fi

OUT="$REPO/dozo/.stage/hiz/$(date -u +%Y%m%dT%H%M%SZ)"
mkdir -p "$OUT"
# shellcheck disable=SC2329 # runs through the EXIT trap below
cleanup() { docker rm -f "$NAME" >/dev/null 2>&1 || true; }
trap cleanup EXIT
trap 'exit 2' INT TERM

CACHE=(-v "dozo-e2e-npm:/npm" -e npm_config_cache=/npm/cache)
{ docker volume inspect dozo-e2e-npm >/dev/null 2>&1 || docker volume create dozo-e2e-npm >/dev/null 2>&1; } \
  && docker run --rm -v dozo-e2e-npm:/npm "$NODE_IMAGE" chmod -R a+rwX /npm >/dev/null 2>&1 || CACHE=()

# Linux: the host's network, so a local stack on this machine is reachable too.
NET=(); [ "$(uname -s)" = Linux ] && NET=(--network host)
say "site ${HIZ_SITE_URL:-https://dozo.bot}, app ${HIZ_APP_URL:-https://app.dozo.bot}, ${HIZ_RUNS:-5} runs, output $OUT"
docker run --init --rm --name "$NAME" --cpus "${DOZO_E2E_CPUS:-3}" --memory "${DOZO_E2E_MEMORY:-6g}" \
  --ipc=host --user "$(id -u):$(id -g)" "${NET[@]}" \
  -e HOME=/tmp -e HIZ_SITE_URL -e HIZ_APP_URL -e HIZ_RUNS -e HIZ_OUT=/out "${ACCOUNT[@]}" \
  -v "$HERE:/suite:ro" -v "$OUT:/out" ${CACHE[@]+"${CACHE[@]}"} \
  "$IMAGE" bash -c '
    set -e
    mkdir /tmp/work && cd /tmp/work
    tar -C /suite --exclude=node_modules -cf - . | tar -xf -
    npm ci --prefer-offline --no-audit --no-fund --loglevel=error >/dev/null \
      || { echo "hiz: npm ci failed" >&2; exit 2; }
    set +e
    node measure.mjs
  ' &
wait $!; rc=$?
line="$(cat "$OUT/verdict.txt" 2>/dev/null || true)"
[ -n "$line" ] || line="HIZ: FAIL (ölçüm tamamlanmadı, kod $rc)"
say "report: $OUT/RAPOR.md"
echo "$line"
case "$line" in "HIZ: OK"*) [ "$rc" -eq 0 ] && exit 0 ;; esac
exit 2

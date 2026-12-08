#!/usr/bin/env bash
# The relay deploy that .github/workflows/dozo-relay-deploy.yml runs with nobody at a terminal. Not
# a second deploy path: the README's `wrangler deploy` through docker.sh, then what a person did by
# eye, a look at the live relay, and the version before put back when the new one does not answer.
#   deploy-ci.sh <relay url>      for example https://relay.example.com (https, no path)
# The look registers a channel at <relay url> as a host does, until it is answered or
# DOZO_RELAY_LOOK_SECONDS (default 60) pass. Nobody pairs that channel: the relay deletes it a few
# minutes later. A relay that does not answer before the deploy, or a Worker that does not serve a
# single version to all traffic (a gradual deployment), stops the run with nothing deployed. When
# the deploy or the look after it fails and the active version changed, `wrangler rollback` to the
# version before; the run fails whatever the rollback did.
# Needs the npm install done and CLOUDFLARE_API_TOKEN and CLOUDFLARE_ACCOUNT_ID in the environment
# (docker.sh hands them to wrangler); no value is printed.
# Last line: RELAY-DEPLOY: PASS|FAIL (...). Exit 0 pass, 2 failure, 64 usage.
set -Eeuo pipefail
export LC_ALL=C

here=$(cd "$(dirname "$0")" && pwd)
actions=${GITHUB_ACTIONS:-}

[ $# -eq 1 ] && [[ $1 =~ ^https://[^/[:space:]]+$ ]] || {
  echo "usage: deploy-ci.sh https://<relay host>" >&2
  exit 64
}
url=$1

# verdict PASS|FAIL <text>: the last line, also in the run's summary; a failure is an annotation too.
verdict() {
  local line="RELAY-DEPLOY: $1 ($2)"
  [ "$1" = PASS ] || [ "$actions" != true ] || printf '::error title=dozo-relay-deploy::%s\n' "$line"
  [ -z "${GITHUB_STEP_SUMMARY:-}" ] || printf '%s\n' "$line" >>"$GITHUB_STEP_SUMMARY"
  echo "$line"
  [ "$1" != PASS ] || exit 0
  exit 2
}

wrangler() { "$here/docker.sh" npx wrangler "$@"; }

# The version that serves all traffic now. Empty when it cannot be read, or two share the traffic.
active() {
  local ids
  ids=$(wrangler deployments status --json | grep -oE '"version_id": *"[0-9a-f-]+"' | grep -oE '[0-9a-f-]{36}') || true
  [ "$(grep -c . <<<"$ids")" -ne 1 ] || printf '%s' "$ids"
}

key() { head -c "$1" /dev/urandom | base64 | tr '+/' '-_' | tr -d '=\n'; }

# One registration with fresh verifiers and a one-minute offer. Prints the status code.
register() {
  local body expires code
  body=$(mktemp)
  expires=$((($(date +%s) + 60) * 1000))
  code=$(curl -sS --max-time 10 -o "$body" -w '%{http_code}' -X POST -H 'Content-Type: application/json' \
    --data "{\"hostVerifier\":\"$(key 32)\",\"pairVerifier\":\"$(key 32)\",\"pairExpiresAt\":$expires}" \
    "$url/v1/channels" 2>/dev/null) || code=${code:-000}
  grep -qE '^\{"channel":"[A-Za-z0-9_-]{22}"\}$' "$body" || [ "$code" != 201 ] || code="201 without a channel"
  rm -f "$body"
  printf '%s' "$code"
}

# look: registrations until one is answered with a channel. The last answer is in $look_said.
look_said=""
look() {
  local deadline=$((SECONDS + ${DOZO_RELAY_LOOK_SECONDS:-60}))
  while :; do
    look_said=$(register)
    [ "$look_said" != 201 ] || return 0
    [ "$SECONDS" -lt "$deadline" ] || return 1
    sleep "${DOZO_RELAY_LOOK_INTERVAL:-5}"
  done
}

# Before anything changes: when the relay cannot be seen from here now, the look after the deploy
# would fail whatever the version did, and a healthy one would be rolled back for it.
look || verdict FAIL "the live relay does not register a channel from this runner before the deploy (answers $look_said); nothing was deployed"
previous=$(active)
[ -n "$previous" ] || verdict FAIL "no single version serves the relay now (unreadable, or a gradual deployment), so there would be nothing to roll back to; nothing was deployed"
echo "[relay-deploy] active version before: $previous"

why=""
if ! wrangler deploy; then
  why="wrangler deploy failed"
elif ! look; then
  why="the relay does not register a channel after the deploy (answers $look_said)"
fi
[ -n "$why" ] || verdict PASS "live at $url, was version $previous"

now=$(active)
if [ "$now" = "$previous" ]; then
  back="the active version is still $previous, so nothing is rolled back"
elif wrangler rollback "$previous" --message "dozo-relay-deploy: $why"; then
  back="ROLLED BACK to version $previous; a rollback does not undo a Durable Object migration"
else
  back="ROLLBACK to version $previous FAILED: the relay needs a person now"
fi
verdict FAIL "$why; $back"

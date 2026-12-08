#!/usr/bin/env bash
# Offline checks of the unattended relay deploy (deploy-ci.sh and .github/workflows/dozo-relay-deploy.yml).
# deploy-ci.sh runs from a scratch folder beside a stub docker.sh that answers as wrangler does, with
# a stub curl as the live relay; no Docker, no Cloudflare, no network. Run by `gate.sh olc`.
# Usage: deploy-ci.test.sh. Exit 0 all pass, 1 a case failed (each is printed).
set -uo pipefail

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ROOT="$(cd "$HERE/../../.." && pwd)"
WORKFLOW="$ROOT/.github/workflows/dozo-relay-deploy.yml"
WORK=$(mktemp -d "${TMPDIR:-/tmp}/dozo-relay-ci-test.XXXXXX")
FAILED=0
bad() { FAILED=1; echo "[relay-ci.test] FAIL: $*"; }
trap 'rm -rf "$WORK"' EXIT

OLD=11111111-1111-4111-8111-111111111111
NEW=22222222-2222-4222-8222-222222222222
mkdir -p "$WORK/w" "$WORK/bin"
cp "$HERE/deploy-ci.sh" "$WORK/w/"
status() { printf '{\n  "id": "d",\n  "versions": [\n%s\n  ]\n}\n' "$(for id in "$@"; do printf '    { "version_id": "%s", "percentage": 100 }\n' "$id"; done | paste -sd, -)"; }

# wrangler through docker.sh: `deploy` does what $WORK/deploy says (ok, fail: failed after the new
# version went live, refused: failed with nothing changed) and the relay becomes $WORK/relay.after.
cat >"$WORK/w/docker.sh" <<STUB
#!/usr/bin/env bash
echo "\$*" >>"$WORK/calls"
[ "\$1 \$2" = "npx wrangler" ] || exit 9
case \$3 in
  deployments) cat "$WORK/status" ;;
  deploy)
    [ -n "\${CLOUDFLARE_API_TOKEN:-}" ] && [ -n "\${CLOUDFLARE_ACCOUNT_ID:-}" ] || exit 8
    plan=\$(cat "$WORK/deploy")
    [ "\$plan" = refused ] && exit 1
    printf '{ "versions": [ { "version_id": "$NEW", "percentage": 100 } ] }\n' >"$WORK/status"
    cp "$WORK/relay.after" "$WORK/relay"
    [ "\$plan" = ok ] ;;
  rollback) [ "\$(cat "$WORK/rollback")" = ok ] ;;
  *) exit 9 ;;
esac
STUB
# The relay: `up` answers a registration with a channel, `empty` with 201 and no channel, a number with that code.
cat >"$WORK/bin/curl" <<STUB
#!/usr/bin/env bash
out=""
while [ \$# -gt 0 ]; do
  case \$1 in -o) out=\$2; shift ;; --data) printf '%s\n' "\$2" >>"$WORK/sent" ;; esac
  shift
done
case \$(cat "$WORK/relay") in
  up) echo '{"channel":"AAAAAAAAAAAAAAAAAAAAAA"}' >"\$out"; printf 201 ;;
  empty) : >"\$out"; printf 201 ;;
  *) : >"\$out"; cat "$WORK/relay" | tr -d '\n' ;;
esac
STUB
chmod +x "$WORK/w/docker.sh" "$WORK/w/deploy-ci.sh" "$WORK/bin/curl"

# case <relay before> <relay after> <deploy> <rollback> [status versions...]: one run, output in $out, exit in $rc.
case_() {
  printf '%s\n' "$1" >"$WORK/relay"
  printf '%s\n' "$2" >"$WORK/relay.after"
  printf '%s\n' "$3" >"$WORK/deploy"
  printf '%s\n' "$4" >"$WORK/rollback"
  shift 4
  status "${@:-$OLD}" >"$WORK/status"
  rm -f "$WORK/calls" "$WORK/sent"
  out=$(env -i PATH="$WORK/bin:$PATH" CLOUDFLARE_API_TOKEN=t CLOUDFLARE_ACCOUNT_ID=a \
    DOZO_RELAY_LOOK_SECONDS=0 DOZO_RELAY_LOOK_INTERVAL=0 bash "$WORK/w/deploy-ci.sh" https://relay.example.com 2>&1)
  rc=$?
}
last() { tail -n 1 <<<"$out"; }
called() { grep -q "$1" "$WORK/calls" 2>/dev/null; }

case_ up up ok ok
[ "$rc" = 0 ] && [ "$(last)" = "RELAY-DEPLOY: PASS (live at https://relay.example.com, was version $OLD)" ] || bad "pass: $rc $(last)"
called '^npx wrangler deploy$' || bad "pass: wrangler deploy was not run"
! called rollback || bad "pass: a healthy version was rolled back"
# What a host sends: two fresh 32-byte verifiers and an offer that ends within the pairing window.
now=$(($(date +%s) * 1000))
while read -r body; do
  [[ $body =~ ^\{\"hostVerifier\":\"[A-Za-z0-9_-]{43}\",\"pairVerifier\":\"[A-Za-z0-9_-]{43}\",\"pairExpiresAt\":([0-9]+)\}$ ]] &&
    [ "${BASH_REMATCH[1]}" -gt "$now" ] && [ "${BASH_REMATCH[1]}" -le $((now + 600000)) ] || bad "pass: a registration the relay would refuse: $body"
done <"$WORK/sent"
[ "$(sort -u "$WORK/sent" | wc -l)" = 2 ] || bad "pass: the two looks did not register with fresh verifiers"

case_ 502 up ok ok
[ "$rc" = 2 ] && [[ $(last) == *"before the deploy (answers 502); nothing was deployed)" ]] || bad "down before: $rc $(last)"
! called 'wrangler deploy$' || bad "down before: deployed over a relay that could not be seen"

case_ empty up ok ok
[ "$rc" = 2 ] && [[ $(last) == *"(answers 201 without a channel)"* ]] || bad "201 without a channel counted as up: $rc $(last)"

case_ up up ok ok "$OLD" "$NEW"
[ "$rc" = 2 ] && [[ $(last) == *"gradual deployment"*"nothing was deployed)" ]] || bad "gradual: $rc $(last)"
! called 'wrangler deploy$' || bad "gradual: deployed with no single version to come back to"

case_ up up refused ok
[ "$rc" = 2 ] && [ "$(last)" = "RELAY-DEPLOY: FAIL (wrangler deploy failed; the active version is still $OLD, so nothing is rolled back)" ] || bad "refused: $rc $(last)"
! called rollback || bad "refused: rolled back with nothing changed"

case_ up up fail ok
[ "$rc" = 2 ] && [[ $(last) == *"wrangler deploy failed; ROLLED BACK to version $OLD;"* ]] || bad "deploy failed after going live: $rc $(last)"

case_ up 503 ok ok
[ "$rc" = 2 ] && [[ $(last) == *"after the deploy (answers 503); ROLLED BACK to version $OLD;"* ]] || bad "down after: $rc $(last)"
called "^npx wrangler rollback $OLD --message " || bad "down after: no rollback to the version before"

case_ up 503 ok failed
[ "$rc" = 2 ] && [[ $(last) == *"ROLLBACK to version $OLD FAILED: the relay needs a person now)" ]] || bad "rollback failed: $rc $(last)"

for url in http://relay.example.com https://relay.example.com/ ""; do
  env -i PATH="$PATH" bash "$HERE/deploy-ci.sh" $url >/dev/null 2>&1
  [ $? = 64 ] || bad "usage: '$url' was taken"
done

# --- the workflow ---
# What keeps the Cloudflare token where it belongs; a change here is a decision, not a cleanup.
wf=$(grep -v '^ *#' "$WORKFLOW" 2>/dev/null) || bad "workflow: $WORKFLOW is missing"
! grep -q 'pull_request' <<<"$wf" || bad "workflow: it must never run for a pull request"
grep -qx 'permissions: {}' <<<"$wf" || bad "workflow: the top-level permissions are not empty"
grep -qx '  cancel-in-progress: false' <<<"$wf" || bad "workflow: a running deploy could be cancelled by a newer one"
COND="github.ref == 'refs/heads/main' && (github.event_name == 'workflow_dispatch' || vars.DOZO_AUTO_RELAY_DEPLOY == 'on')"
grep -qxF "    if: $COND" <<<"$wf" || bad "workflow: the test job does not wait for main and DOZO_AUTO_RELAY_DEPLOY=on (or a person's run)"
grep -qF "  group: \${{ ($COND) && 'dozo-relay-deploy' || " <<<"$wf" || bad "workflow: the concurrency group and the test job's condition differ"
[ "$(grep -c '^    needs: test$' <<<"$wf")" = 1 ] || bad "workflow: the deploy job does not wait for the tests"
[ "$(grep -c 'uses: actions/checkout@' <<<"$wf")" = "$(grep -c '^          persist-credentials: false$' <<<"$wf")" ] || bad "workflow: a checkout leaves its token in .git/config"
[ "$(grep -c '^    environment: relay$' <<<"$wf")" = 1 ] || bad "workflow: exactly one job may use the relay environment"
! grep 'uses:' <<<"$wf" | grep -qvE 'uses: [^@ ]+@[0-9a-f]{40} # v[0-9]' || bad "workflow: an action is not pinned to a full commit with its version"
! sed -n '1,/^  deploy:$/p' <<<"$wf" | grep -q 'secrets\.' || bad "workflow: a job before the deploy job reads a secret (the tests run the repository's code)"
# The same paths as dozo-relay.yml, the pull request check of the same code.
paths() { sed -n '/^    paths:$/,/^[^ ]/p' "$1" | grep -oE '"[^"]+"' | grep -v '\.github/workflows/'; }
[ "$(paths "$ROOT/.github/workflows/dozo-relay.yml")" = "$(paths "$WORKFLOW")" ] || bad "workflow: its paths differ from dozo-relay.yml's"

[ "$FAILED" -eq 0 ] && echo "[relay-ci.test] PASS"
exit "$FAILED"

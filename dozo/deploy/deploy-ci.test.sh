#!/usr/bin/env bash
# Offline checks of the unattended deploy (deploy-ci.sh, .github/workflows/dozo-deploy.yml and
# dozo-site-deploy.yml, and the lines of deploy.sh it reads). deploy-ci.sh and the real outage-probe.sh run from a
# scratch repository beside a stub deploy.sh that prints what the real one prints, with a stub curl
# as the live app; no ssh, no network. Run by `gate.sh olc`.
# Usage: deploy-ci.test.sh. Exit 0 all pass, 1 a case failed (each is printed).
set -uo pipefail

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ROOT="$(cd "$HERE/../.." && pwd)"
WORKFLOW="$ROOT/.github/workflows/dozo-deploy.yml"
WORK=$(mktemp -d "${TMPDIR:-/tmp}/dozo-ci-test.XXXXXX")
FAILED=0
bad() { FAILED=1; echo "[ci.test] FAIL: $*"; }
trap 'rm -rf "$WORK"' EXIT

R="$WORK/repo" CI="$WORK/ci" H="$WORK/home"
mkdir -p "$R/dozo/deploy" "$WORK/bin" "$H"
cp "$HERE/deploy-ci.sh" "$HERE/outage-probe.sh" "$R/dozo/deploy/"
git -C "$R" init -q
git -C "$R" -c user.name=test -c user.email=test@example.invalid commit -q --allow-empty -m one
TAG=$(git -C "$R" rev-parse --short=12 HEAD)
PREV=aaaaaaaaaaa1

# deploy.sh's stand-in: records how it was called, then does what $WORK/plan.<action> says.
cat >"$R/dozo/deploy/deploy.sh" <<STUB
#!/usr/bin/env bash
echo "\$*" >>"$WORK/calls"
[ "\$1" != deploy ] || env >"$WORK/env.seen"
. "$WORK/plan.\$1"
STUB
# The live app: what $WORK/code says (at 200 the stream and the socket answer 401, as they do
# without a session). `flaky` fails every second request of each target, never two in a row.
# The landing page at site.example answers with what $WORK/page holds, and fails when it is empty.
cat >"$WORK/bin/curl" <<STUB
#!/usr/bin/env bash
case "\$*" in *https://site.example/*) [ -s "$WORK/page" ] && cat "$WORK/page" && exit 0; exit 22 ;; esac
code=\$(cat "$WORK/code")
if [ "\$code" = flaky ]; then
  count="$WORK/n.\$(printf '%s' "\$*" | cksum | cut -d' ' -f1)"
  n=\$(cat "\$count" 2>/dev/null || echo 0)
  echo \$((n + 1)) >"\$count"
  [ \$((n % 2)) -eq 1 ] && code=502 || code=200
fi
case "\$*" in *devices/connect* | *notifications/subscribe*) [ "\$code" != 200 ] || code=401 ;; esac
echo "\$code 0.01"
STUB
# The resolver: the addresses ssh would name in an error.
printf '#!/bin/sh\necho "192.0.2.7 STREAM host.example"\necho "192.0.2.7 DGRAM"\necho "2001:db8::7 STREAM"\n' >"$WORK/bin/getent"
chmod +x "$R/dozo/deploy/deploy.sh" "$WORK/bin/curl" "$WORK/bin/getent"

# ci <action> [NAME=value...]: nothing of this shell's environment reaches it (olc itself runs in
# GitHub Actions, whose variables would change what it prints).
ci() {
  local action=$1
  shift
  env -i PATH="$WORK/bin:$PATH" HOME="$H" DOZO_CI_DIR="$CI" DOZO_CI_LOOK_SECONDS=0 DOZO_PROBE_INTERVAL=0.2 \
    "$@" bash "$R/dozo/deploy/deploy-ci.sh" "$action" 2>&1
}
is600() { [ -n "$(find "$1" -perm 600 2>/dev/null)" ]; }

# --- setup ---
ssh-keygen -q -t ed25519 -N '' -C '' -f "$WORK/k" || bad "ssh-keygen is needed for this test"
ssh-keygen -q -t ed25519 -N 'a passphrase' -C '' -f "$WORK/kp"
# Pasted from a machine that ends lines with CR LF, as a secret can be.
KEY=$(sed 's/$/\r/' "$WORK/k")
KNOWN="[host.example]:2222 $(cut -d' ' -f1,2 "$WORK/k.pub")"$'\r'
# A value a careless writer would let the shell run or split when the settings file is read.
API="k'e\"y \$(touch $WORK/pwned) \`touch $WORK/pwned\` \\ end"
GOOD=(DOZO_DEPLOY_SSH=deployer@host.example DOZO_DEPLOY_SSH_PORT=2222 "DOZO_DEPLOY_SSH_KEY=$KEY"
  "DOZO_DEPLOY_KNOWN_HOSTS=$KNOWN" DOKPLOY_URL=https://panel.example:3000 DOKPLOY_COMPOSE_ID=cmp1
  "DOKPLOY_API_KEY=$API" DOZO_DEPLOY_DOMAIN=dozo.example DOZO_DEPLOY_BUILD=host)

out=$(ci setup GITHUB_ACTIONS=true "${GOOD[@]}") || bad "setup: failed on good settings: $out"
got=$(env -i bash -c '. "$1"; printf "%s|" "$DOZO_DEPLOY_SSH" "$DOZO_DEPLOY_DOMAIN" "$DOKPLOY_URL" "$DOKPLOY_COMPOSE_ID" "$DOKPLOY_API_KEY" "$DOZO_DEPLOY_BUILD" "$DOZO_DEPLOY_PUBLIC_LOG" "$DOZO_DEPLOY_BUILD_RETRY"' _ "$CI/deploy.conf" 2>&1)
# The last two are not passed in: an unattended run always keeps the host's container logs out of
# its public log and asks deploy.sh to try a failed image build once more.
[ "$got" = "dozo-production|dozo.example|https://panel.example:3000|cmp1|$API|host|1|1|" ] ||
  bad "setup: the settings file does not read back as given: $got"
[ ! -e "$WORK/pwned" ] || bad "setup: reading the settings file ran a command from a value"
! grep -q '^DOZO_DEPLOY_DIR=' "$CI/deploy.conf" || bad "setup: an unset optional setting was written (deploy.sh's default would be lost)"
for f in "$CI/key" "$CI/known_hosts" "$CI/deploy.conf" "$H/.ssh/config"; do
  is600 "$f" || bad "setup: $f is not readable by its owner only"
done
# What ssh itself reads from the alias, not the text of the file.
cfg=$(ssh -F "$H/.ssh/config" -G dozo-production 2>&1)
for want in "hostname host.example" "user deployer" "port 2222" "batchmode yes" "identitiesonly yes" \
  "identityfile $CI/key" "userknownhostsfile $CI/known_hosts" "globalknownhostsfile /dev/null"; do
  grep -qxF "$want" <<<"$cfg" || bad "setup: ssh does not read '$want' from the alias"
done
grep -qxE 'stricthostkeychecking (true|yes)' <<<"$cfg" || bad "setup: the alias does not pin the host key (StrictHostKeyChecking is not yes)"
# The pinned key is the one ssh would accept for that host and port, and no other host.
ssh-keygen -F '[host.example]:2222' -f "$CI/known_hosts" >/dev/null || bad "setup: the pinned host key was not written as given"
# Nothing secret is printed; the host names appear only in the lines that mask them.
case $out in *"$API"* | *"$(sed -n 2p "$WORK/k")"* | *cmp1*) bad "setup: a secret was printed: $out" ;; esac
for want in host.example panel.example 192.0.2.7 2001:db8::7; do
  grep -qxF "::add-mask::$want" <<<"$out" || bad "setup: $want is not masked (the ssh host, the panel's host and their addresses must be): $out"
done
! grep -v '^::add-mask::' <<<"$out" | grep -q 'host\.example\|panel\.example' || bad "setup: a host name was printed outside a mask: $out"

# cleanup takes away what setup wrote, and a config that is not its own stays.
ci cleanup >/dev/null || bad "cleanup: failed"
[ ! -e "$CI" ] && [ ! -e "$H/.ssh/config" ] || bad "cleanup: left files behind: $(ls -A "$CI" "$H/.ssh" 2>&1)"
echo "Host mine" >"$H/.ssh/config"
ci cleanup >/dev/null
[ "$(cat "$H/.ssh/config")" = "Host mine" ] || bad "cleanup: removed an ssh config it did not write"

# Refusals: exit 2, the setting named, no settings file left to deploy with.
out=$(ci setup "${GOOD[@]}")
[ $? -eq 2 ] && [ "$(cat "$H/.ssh/config")" = "Host mine" ] && [ ! -e "$CI/deploy.conf" ] ||
  bad "setup: wrote over an existing ~/.ssh/config: $out"
rm -f "$H/.ssh/config"
refused() { # refused <what> <name in the message> <NAME=value...>
  local what=$1 name=$2 out rc
  shift 2
  out=$(ci setup "${GOOD[@]}" "$@")
  rc=$?
  [ "$rc" -eq 2 ] || bad "setup: $what was not refused (exit $rc): $out"
  case $out in *"FAIL: $name"*) ;; *) bad "setup: $what: the message does not name $name: $out" ;; esac
  [ ! -e "$CI/deploy.conf" ] && [ ! -e "$H/.ssh/config" ] || bad "setup: $what left settings to deploy with"
  [ ! -e "$CI/key" ] || bad "setup: $what left the key on disk"
  ci cleanup >/dev/null
}
refused "a key with a passphrase" DOZO_DEPLOY_SSH_KEY "DOZO_DEPLOY_SSH_KEY=$(cat "$WORK/kp")"
refused "an empty key" DOZO_DEPLOY_SSH_KEY DOZO_DEPLOY_SSH_KEY=
refused "an ssh alias" DOZO_DEPLOY_SSH DOZO_DEPLOY_SSH=production
refused "a port inside the ssh address" DOZO_DEPLOY_SSH DOZO_DEPLOY_SSH=deployer@host.example:2222
refused "a port that is not a number" DOZO_DEPLOY_SSH_PORT DOZO_DEPLOY_SSH_PORT=22x
refused "a panel without https" DOKPLOY_URL DOKPLOY_URL=http://panel.example
refused "a panel address with a path" DOKPLOY_URL DOKPLOY_URL=https://panel.example/
refused "an address as the domain" DOZO_DEPLOY_DOMAIN DOZO_DEPLOY_DOMAIN=https://dozo.example
refused "no pinned host key" DOZO_DEPLOY_KNOWN_HOSTS DOZO_DEPLOY_KNOWN_HOSTS=
out=$(ci bogus)
[ $? -eq 64 ] || bad "an unknown action is not a usage error: $out"

# --- run ---
ci setup "${GOOD[@]}" >/dev/null || bad "setup before the run cases failed"
STARTED="echo '[deploy] panel: deploying $TAG (was $PREV)'"
PASSED="echo '[deploy] DEPLOY: PASS ($TAG at https://dozo.example/)'"
FAILS="echo '[deploy] FAIL: health check on the host failed' >&2; exit 2"
# case_run <name> <deploy plan> <rollback plan> <live code at the start> <want exit> <want calls> <want in the last line> [NAME=value...]
case_run() {
  local name=$1 want_rc=$5 want_calls=$6 want_line=$7 out rc calls
  printf '%s\n' "$2" >"$WORK/plan.deploy"
  printf '%s\n' "$3" >"$WORK/plan.rollback"
  echo "$4" >"$WORK/code"
  : >"$WORK/calls"
  shift 7
  out=$(ci run "$@")
  rc=$?
  calls=$(tr '\n' ',' <"$WORK/calls")
  [ "$rc" -eq "$want_rc" ] || bad "run, $name: exit $rc, want $want_rc: $out"
  [ "$calls" = "$want_calls" ] || bad "run, $name: deploy.sh was called as '$calls', want '$want_calls'"
  case $(tail -n 1 <<<"$out") in
    "DEPLOY-CI: "*"$want_line"*) ;;
    *) bad "run, $name: the last line is '$(tail -n 1 <<<"$out")', want one with '$want_line'" ;;
  esac
  LAST=$out
}

case_run "a healthy release" "$STARTED; $PASSED" "exit 9" 200 0 "deploy," "PASS ($TAG live at https://dozo.example/, was $PREV)"
grep -qxF "DOZO_DEPLOY_CONF=$CI/deploy.conf" "$WORK/env.seen" || bad "run: deploy.sh was not pointed at the settings setup wrote"
# The settings stay shell variables of deploy.sh: nothing it starts inherits them.
! grep -qE '^(DOKPLOY_|DOZO_DEPLOY_(SSH|DOMAIN))' "$WORK/env.seen" || bad "run: a setting was exported into deploy.sh's environment: $(grep -oE '^(DOKPLOY_|DOZO_DEPLOY_)[A-Z_]+' "$WORK/env.seen" | tr '\n' ' ')"
grep -q '^\[deploy-ci\] \[probe\] longest outage' <<<"$LAST" || bad "run: the look from outside is not in the log: $LAST"

# A build that failed once and passed on deploy.sh's second try is a release like any other, and the
# verdict says so: the cause of a failure that nobody reads comes back.
case_run "a release whose build passed on the second try" \
  "echo '[deploy] the image build failed, trying once more (DOZO_DEPLOY_BUILD_RETRY=1)'; $STARTED; $PASSED" "exit 9" 200 \
  0 "deploy," "PASS ($TAG live at https://dozo.example/, was $PREV; the image build failed once and passed on its second try, the log has the first try's output)"

# One lost request, even the last one, is not an outage: a healthy release is never rolled back for it.
case_run "a healthy release behind a link that loses requests" "$STARTED; $PASSED" "exit 9" flaky 0 "deploy," "PASS ($TAG live"

case_run "a failure before the panel started" "echo '[deploy] FAIL: the image build failed' >&2; exit 2" "exit 9" 200 \
  2 "deploy," "FAIL ($TAG: deploy.sh failed (exit 2); the panel was not started, so nothing was replaced"

case_run "a failure after the panel started" "$STARTED; $FAILS" "echo back" 200 \
  2 "deploy,rollback $PREV," "ROLLED BACK to $PREV; a rollback does not undo a database migration)"

# Two looks in one run: the second must read its own answers, not the first one's.
case_run "a release that does not answer from outside" "$STARTED; $PASSED; echo 502 >$WORK/code" "echo back" 200 \
  2 "deploy,rollback $PREV," "not answering from outside after the deploy: "
case $LAST in *"api answers 502"*"ROLLED BACK to $PREV"*) ;; *) bad "run: the target that is down is not named: $(tail -n 1 <<<"$LAST")" ;; esac

# Down before the deploy (or a CDN that turns the runner away): the look afterwards could not tell
# a bad release from that, so nothing is deployed and nothing is rolled back.
case_run "an app that does not answer before the deploy" "$STARTED; $PASSED" "exit 9" 403 \
  2 "" "so a release could not be checked afterwards; nothing was deployed)"
case $LAST in *"does not answer from this runner before the deploy ("*"api answers 403"*) ;; *) bad "run: the look before the deploy does not say what is down: $(tail -n 1 <<<"$LAST")" ;; esac

case_run "a pass that names no tag" "$STARTED; echo '[deploy] DEPLOY: PASS (000000000000 at https://dozo.example/)'" "echo back" 200 \
  2 "deploy,rollback $PREV," "deploy.sh did not report $TAG live; ROLLED BACK to $PREV"

case_run "a rollback that fails" "$STARTED; $FAILS" "exit 2" 200 \
  2 "deploy,rollback $PREV," "ROLLBACK to $PREV FAILED: the host needs a person now)"

case_run "a first release that fails" "echo '[deploy] panel: deploying $TAG (was nothing)'; $FAILS" "exit 9" 200 \
  2 "deploy," "nothing to roll back to)"

case_run "a failure over a tag that is not a release's" "echo '[deploy] panel: deploying $TAG (was latest)'; $FAILS" "exit 9" 200 \
  2 "deploy," "nothing to roll back to)"

case_run "the same release again, failing" "echo '[deploy] panel: deploying $TAG (was $TAG)'; $FAILS" "exit 9" 200 \
  2 "deploy," "nothing to roll back to)"

# Another commit's line is not this run's release: no rollback on its word.
case_run "a line about another commit" "echo '[deploy] panel: deploying bbbbbbbbbbb2 (was $PREV)'; $FAILS" "exit 9" 200 \
  2 "deploy," "the panel was not started"

: >"$WORK/summary"
case_run "a failure on a runner" "$STARTED; $FAILS" "echo back" 200 2 "deploy,rollback $PREV," "ROLLED BACK" \
  GITHUB_ACTIONS=true "GITHUB_STEP_SUMMARY=$WORK/summary"
grep -q "^::error title=dozo-deploy::DEPLOY-CI: FAIL ($TAG: " <<<"$LAST" || bad "run: a failure is not an error annotation: $LAST"
grep -q "^DEPLOY-CI: FAIL ($TAG: .*ROLLED BACK to $PREV" "$WORK/summary" || bad "run: the verdict is not in the step summary"
ci cleanup >/dev/null

# --- site ---
# Two commits: the one before (its deploy.sh is the stand-in) and this run's. The stand-in does
# what $WORK/site.<its commit> says, so this run's publish and the rollback's can differ.
git -C "$R" add dozo/deploy/deploy.sh
git -C "$R" -c user.name=test -c user.email=test@example.invalid commit -q -m two
SPREV=$(git -C "$R" rev-parse --short=12 HEAD)
git -C "$R" -c user.name=test -c user.email=test@example.invalid commit -q --allow-empty -m three
STAG=$(git -C "$R" rev-parse --short=12 HEAD)
printf '. "%s/site-plan.$(git -C "$(dirname "$0")" rev-parse --short=12 HEAD)"\n' "$WORK" >"$WORK/plan.site"
COPIED="echo '[deploy] copy the landing page to the host'"
SPASSED="echo '[deploy] DEPLOY: PASS (site at https://site.example/)'"
ci setup "${GOOD[@]}" DOKPLOY_SITE_COMPOSE_ID=site1 DOZO_SITE_DOMAIN=site.example >/dev/null || bad "setup before the site cases failed"
grep -qx 'DOKPLOY_SITE_COMPOSE_ID=site1' "$CI/deploy.conf" || bad "setup: the site's compose id is not in the settings file"
# case_site <name> <this commit's plan> <the commit before's plan> <page at the start> <want exit> <want calls> <want in the last line>
case_site() {
  local name=$1 want_rc=$5 want_calls=$6 want_line=$7 out rc calls
  printf '%s\n' "$2" >"$WORK/site-plan.$STAG"
  printf '%s\n' "$3" >"$WORK/site-plan.$SPREV"
  printf '%s' "$4" >"$WORK/page"
  : >"$WORK/calls"
  out=$(ci site)
  rc=$?
  calls=$(tr '\n' ',' <"$WORK/calls")
  [ "$rc" -eq "$want_rc" ] || bad "site, $name: exit $rc, want $want_rc: $out"
  [ "$calls" = "$want_calls" ] || bad "site, $name: deploy.sh was called as '$calls', want '$want_calls'"
  case $(tail -n 1 <<<"$out") in
    "DEPLOY-CI: "*"$want_line"*) ;;
    *) bad "site, $name: the last line is '$(tail -n 1 <<<"$out")', want one with '$want_line'" ;;
  esac
  [ "$(git -C "$R" worktree list | wc -l)" = 1 ] || bad "site, $name: left a worktree behind"
}
PAGE='<html><title>Dozo</title>'
case_site "a healthy publish" "$COPIED; $SPASSED" "exit 9" "$PAGE" 0 "site," "PASS (landing page of $STAG live at https://site.example/)"
case_site "a page that does not answer before" "$COPIED; $SPASSED" "exit 9" "" 2 "" "nothing was deployed)"
case_site "another page at the address" "$COPIED; $SPASSED" "exit 9" "<title>Parked domain</title>" 2 "" "nothing was deployed)"
case_site "a failure before the copy" "echo '[deploy] FAIL: DOKPLOY_SITE_COMPOSE_ID is not set' >&2; exit 2" "exit 9" "$PAGE" \
  2 "site," "deploy.sh site failed (exit 2); nothing was copied to the host, so nothing is rolled back)"
case_site "a failure after the copy" "$COPIED; echo '[deploy] FAIL: does not serve what was published' >&2; exit 2" "$COPIED; $SPASSED" "$PAGE" \
  2 "site,site," "ROLLED BACK to the landing page of $SPREV)"
case_site "a pass line about another address" "$COPIED; echo '[deploy] DEPLOY: PASS (site at https://other.example/)'" "$COPIED; $SPASSED" "$PAGE" \
  2 "site,site," "deploy.sh site did not report the page live; ROLLED BACK to the landing page of $SPREV)"
case_site "a rollback that fails" "$COPIED; exit 2" "$COPIED; exit 2" "$PAGE" \
  2 "site,site," "ROLLBACK to the landing page of $SPREV FAILED: the site needs a person now)"
ci cleanup >/dev/null
[ ! -e "$CI" ] || bad "cleanup after site: left files behind: $(ls -A "$CI" 2>&1)"

# --- the real deploy.sh ---
# site() reads these two lines; a change to either must change deploy-ci.sh with it.
grep -qF 'say "copy the landing page to the host"' "$HERE/deploy.sh" ||
  bad "deploy.sh no longer prints 'copy the landing page to the host': deploy-ci.sh site knows from it that the host changed"
# shellcheck disable=SC2016
grep -qF 'url="https://$DOZO_SITE_DOMAIN/"' "$HERE/deploy.sh" && grep -qF 'say "DEPLOY: PASS (site at $url)"' "$HERE/deploy.sh" ||
  bad "deploy.sh site no longer ends with 'DEPLOY: PASS (site at https://<site domain>/)': deploy-ci.sh site takes the page as live from that line"
# run() reads these two lines; a change to either must change deploy-ci.sh with it.
# shellcheck disable=SC2016 # the source text is looked for as written
grep -qF 'say "panel: deploying $tag (was ${previous:-nothing})"' "$HERE/deploy.sh" ||
  bad "deploy.sh no longer prints 'panel: deploying <tag> (was <tag>)': deploy-ci.sh finds the tag to roll back to in that line"
# shellcheck disable=SC2016
grep -qF 'say "DEPLOY: PASS ($tag at https://$DOZO_DEPLOY_DOMAIN/)"' "$HERE/deploy.sh" ||
  bad "deploy.sh no longer ends with 'DEPLOY: PASS (<tag> at https://<domain>/)': deploy-ci.sh takes a release as live from that line"

# shellcheck disable=SC2016
grep -qF 'say "the image build failed, trying once more (DOZO_DEPLOY_BUILD_RETRY=1)"' "$HERE/deploy-ship.sh" ||
  bad "deploy-ship.sh no longer prints 'the image build failed, trying once more (DOZO_DEPLOY_BUILD_RETRY=1)': deploy-ci.sh's verdict names a second try from that line"

# A compose file the panel refuses is taken out of the panel again, or the rollback is refused too.
# Only the compose file goes back; when the panel held none, the caller is told.
sed -n '/^restore_compose() {$/,/^}$/p' "$HERE/deploy.sh" >"$WORK/restore.sh"
restored() { # restored <what the panel held>: what restore_compose sends
  SENT="$WORK/sent" bash -c 'set -o pipefail; DOKPLOY_COMPOSE_ID=c1
    panel() { { echo "$1"; cat; } >"$SENT"; }; . "$1"; restore_compose "$2"' _ "$WORK/restore.sh" "$1" 2>/dev/null
}
restored '{"composeFile":"services: {}\n","env":"A=secret"}' || bad "deploy.sh: restore_compose failed"
[ "$(sed -n 1p "$WORK/sent") $(sed 1d "$WORK/sent" | jq -c .)" = \
  'compose.update {"composeId":"c1","composeFile":"services: {}\n","sourceType":"raw"}' ] ||
  bad "deploy.sh: restore_compose sent '$(cat "$WORK/sent")'"
! restored '{"composeFile":""}' || bad "deploy.sh: restore_compose takes an empty compose file as restored"
# shellcheck disable=SC2016
grep -qF '[ -z "$file" ] || restore_compose "$current" ||' "$HERE/deploy.sh" ||
  bad "deploy.sh: a deployment the panel refuses leaves its compose file in the panel"

# The health check deploy.sh runs on the host, with a service that is not running: a container's
# last log lines are shown to a person and never in a public log.
sed -n "/<<'EOF' || die \"health check on the host failed\"/,/^EOF\$/p" "$HERE/deploy.sh" | sed '1d;$d' >"$WORK/health.sh"
cat >"$WORK/bin/docker" <<'STUB'
#!/usr/bin/env bash
case $1 in
  ps) echo c0ffee ;;
  inspect) echo "exited none 0" ;;
  logs) echo "WHAT A USER WROTE" ;;
esac
STUB
chmod +x "$WORK/bin/docker"
[ -s "$WORK/health.sh" ] || bad "deploy.sh: the host health check was not found (its heredoc moved)"
out=$(PATH="$WORK/bin:$PATH" bash "$WORK/health.sh" project "$TAG" 0 2>&1)
case $out in *"WHAT A USER WROTE"*) ;; *) bad "deploy.sh: a person no longer sees the failing container's last lines: $out" ;; esac
out=$(PATH="$WORK/bin:$PATH" bash "$WORK/health.sh" project "$TAG" 0 1 2>&1)
[ $? -ne 0 ] || bad "deploy.sh: a service that is not running passed the health check"
case $out in
  *"WHAT A USER WROTE"*) bad "deploy.sh: container log lines reach a public log: $out" ;;
  *"postgres: exited none 0"*"docker logs --tail 20 c0ffee"*) ;;
  *) bad "deploy.sh: a public log does not say which service failed and where its lines are: $out" ;;
esac

# --- the workflow ---
# What keeps the production secrets where they belong; a change here is a decision, not a cleanup.
wf=$(grep -v '^ *#' "$WORKFLOW" 2>/dev/null) || bad "workflow: $WORKFLOW is missing"
! grep -q 'pull_request' <<<"$wf" || bad "workflow: it must never run for a pull request"
grep -qx 'permissions: {}' <<<"$wf" || bad "workflow: the top-level permissions are not empty"
grep -qx '  cancel-in-progress: false' <<<"$wf" || bad "workflow: a running deploy could be cancelled by a newer one"
# Once as the gate job's `if`, once in the concurrency group: a run that is skipped must not take the deploy group.
COND="github.ref == 'refs/heads/main' && (github.event_name == 'workflow_dispatch' || vars.DOZO_AUTO_DEPLOY == 'on')"
grep -qxF "    if: $COND" <<<"$wf" || bad "workflow: the gate job does not wait for main and DOZO_AUTO_DEPLOY=on (or a person's run)"
grep -qF "  group: \${{ ($COND) && 'dozo-deploy' || " <<<"$wf" || bad "workflow: the concurrency group and the gate job's condition differ"
[ "$(grep -c '^    needs: gate$' <<<"$wf")" = 1 ] || bad "workflow: the deploy job does not wait for the gate"
[ "$(grep -c 'uses: actions/checkout@' <<<"$wf")" = "$(grep -c '^          persist-credentials: false$' <<<"$wf")" ] || bad "workflow: a checkout leaves its token in .git/config"
[ "$(grep -c '^    environment: production$' <<<"$wf")" = 1 ] || bad "workflow: exactly one job may use the production environment"
! grep 'uses:' <<<"$wf" | grep -qvE 'uses: [^@ ]+@[0-9a-f]{40} # v[0-9]' || bad "workflow: an action is not pinned to a full commit with its version"
! sed -n '1,/^  deploy:$/p' <<<"$wf" | grep -q 'secrets\.' || bad "workflow: a job before the deploy job reads a secret (the gate runs the repository's code)"
! grep -qiE 'StrictHostKeyChecking|accept-new' <<<"$wf" || bad "workflow: host key checking is set outside deploy-ci.sh"
! grep -q 'accept-new\|StrictHostKeyChecking[ =]no' "$HERE/deploy-ci.sh" || bad "deploy-ci.sh: the host key is taken on trust"

# The landing page's workflow: the same guards, one job, its own switch.
wf=$(grep -v '^ *#' "$ROOT/.github/workflows/dozo-site-deploy.yml" 2>/dev/null) || bad "site workflow: it is missing"
! grep -q 'pull_request' <<<"$wf" || bad "site workflow: it must never run for a pull request"
grep -qx 'permissions: {}' <<<"$wf" || bad "site workflow: the top-level permissions are not empty"
grep -qx '  cancel-in-progress: false' <<<"$wf" || bad "site workflow: a running publish could be cancelled by a newer one"
COND="github.ref == 'refs/heads/main' && (github.event_name == 'workflow_dispatch' || vars.DOZO_AUTO_SITE_DEPLOY == 'on')"
grep -qxF "    if: $COND" <<<"$wf" || bad "site workflow: the job does not wait for main and DOZO_AUTO_SITE_DEPLOY=on (or a person's run)"
grep -qF "  group: \${{ ($COND) && 'dozo-site-deploy' || " <<<"$wf" || bad "site workflow: the concurrency group and the job's condition differ"
[ "$(grep -c '^  [a-z-]*:$' <<<"$(sed -n '/^jobs:$/,$p' <<<"$wf")")" = 1 ] || bad "site workflow: a job beside the deploy job (it would run with the same trigger and no gate)"
[ "$(grep -c '^    environment: production$' <<<"$wf")" = 1 ] || bad "site workflow: the deploy job does not use the production environment"
[ "$(grep -c 'uses: actions/checkout@' <<<"$wf")" = "$(grep -c '^          persist-credentials: false$' <<<"$wf")" ] || bad "site workflow: a checkout leaves its token in .git/config"
grep -qx '          fetch-depth: 2' <<<"$wf" || bad "site workflow: the checkout lacks the commit before, which the rollback publishes"
! grep 'uses:' <<<"$wf" | grep -qvE 'uses: [^@ ]+@[0-9a-f]{40} # v[0-9]' || bad "site workflow: an action is not pinned to a full commit with its version"
! grep -qiE 'StrictHostKeyChecking|accept-new' <<<"$wf" || bad "site workflow: host key checking is set outside deploy-ci.sh"
# What deploy.sh site publishes is what triggers it.
for path in dozo/landing/ dozo/deploy/site.nginx.conf dozo/deploy/compose.site.yml dozo/deploy/site-assets.sh dozo/deploy/site-reload.sh; do
  grep -q "^      - \"$path" <<<"$wf" || bad "site workflow: a change to $path does not publish"
done

[ "$FAILED" -eq 0 ] && echo "[ci.test] PASS"
exit "$FAILED"

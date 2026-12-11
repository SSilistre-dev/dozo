#!/usr/bin/env bash
# Offline checks of the unattended iOS release (release-ci.sh and .github/workflows/dozo-mobile-ios.yml).
# release-ci.sh runs from a scratch repository beside a stub build.sh, with stubs for gh (the
# dozo-deploy runs), node (ios-release.mjs, which ios-release.test.mjs covers) and macOS's security;
# the workflow's two inline scripts (the tag, the retry) run as written, with the same gh.
# No Apple account, no network, no Mac. Run by `gate.sh olc`.
# Usage: release-ci.test.sh. Exit 0 all pass, 1 a case failed (each is printed).
set -uo pipefail

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ROOT="$(cd "$HERE/../.." && pwd)"
WORKFLOW="$ROOT/.github/workflows/dozo-mobile-ios.yml"
WORK=$(mktemp -d "${TMPDIR:-/tmp}/dozo-ios-test.XXXXXX")
FAILED=0
bad() { FAILED=1; echo "[ios.test] FAIL: $*"; }
trap 'rm -rf "$WORK"' EXIT

R="$WORK/repo" CI="$WORK/ci"
mkdir -p "$R/dozo/mobile" "$WORK/bin"
g() { git -C "$R" -c user.name=test -c user.email=test@example.invalid "$@"; }
g init -q -b main
g commit -q --allow-empty -m "before the release scripts"
OLD=$(g rev-parse HEAD)
# An upstream sync merged after OLD: what a scheduled release waits for.
g checkout -q -b up && g commit -q --allow-empty -m "upstream" && g checkout -q main
g merge -q --no-ff -m "sync upstream" up && SYNC=$(g rev-parse HEAD)
g update-ref refs/remotes/origin/upstream-main up
cp "$HERE/release-ci.sh" "$R/dozo/mobile/"
# build.sh's stand-in: records the step and what it was given, then does what $WORK/build.<step> says.
cat >"$R/dozo/mobile/build.sh" <<STUB
#!/usr/bin/env bash
echo "\$1" >>"$WORK/calls"
env >"$WORK/env.\$1"
. "$WORK/build.\$1"
STUB
chmod +x "$R/dozo/mobile/build.sh"
g add -A && g commit -q -m "the release scripts"
LIVE=$(g rev-parse HEAD)
g commit -q --allow-empty -m "newer, not deployed"
g update-ref refs/remotes/origin/main HEAD
g checkout -q -b side "$LIVE" && g commit -q --allow-empty -m "never merged"
SIDE=$(g rev-parse HEAD)
g checkout -q main

# gh: the successful dozo-deploy runs, newest first, and what $WORK/jobs.<run id> holds for a run's
# jobs (the stub does not run the --jq filter); a jobs file that is missing is a call that failed.
# Writing a tag and starting a workflow succeed. $WORK/gh.down: every call fails.
cat >"$WORK/bin/gh" <<STUB
#!/usr/bin/env bash
echo "\$*" >>"$WORK/gh.calls"
[ ! -f "$WORK/gh.down" ] || exit 1
case "\$*" in
  *"/workflows/dozo-deploy.yml/runs?"*) cat "$WORK/runs" ;;
  *"/jobs?"*) id=\${2#*/actions/runs/}; cat "$WORK/jobs.\${id%%/*}" ;;
  *"/git/refs"* | *"/dispatches "*) ;;
  *) exit 1 ;;
esac
STUB
# node: ios-release.mjs. `plan` prints $WORK/plan and needs the key as a file; `submit` ends as
# $WORK/submit.rc says.
cat >"$WORK/bin/node" <<STUB
#!/usr/bin/env bash
shift
echo "\$*" >>"$WORK/node.calls"
case "\$1" in
  plan) [ -s "\${DOZO_ASC_KEY_P8:-}" ] || { echo "no key file"; exit 9; }; cat "$WORK/plan" ;;
  submit) exit "\$(cat "$WORK/submit.rc")" ;;
esac
STUB
# security: records its arguments; a keychain is a file; one identity unless $WORK/no.identity.
cat >"$WORK/bin/security" <<STUB
#!/usr/bin/env bash
echo "\$*" >>"$WORK/security.calls"
case "\$1" in
  create-keychain) : >"\${@: -1}" ;;
  delete-keychain) rm -f "\${@: -1}" ;;
  import) [ ! -f "$WORK/bad.password" ] || exit 1 ;;
  find-identity) [ -f "$WORK/no.identity" ] || echo '  1) 0123456789ABCDEF "Apple Distribution: Example Holder (ABCDE12345)"' ;;
  find-certificate) echo '    "alis"<blob>="Apple Distribution: Example Holder (ABCDE12345)"'
    [ ! -f "$WORK/two.certificates" ] || echo '    "alis"<blob>="Apple Distribution: Example Holder (ABCDE12345)"' ;;
esac
STUB
chmod +x "$WORK"/bin/*

# ci <action> [NAME=value...]: nothing of this shell's environment reaches it (olc itself runs in
# GitHub Actions, whose variables would change what it prints).
ci() {
  local action=$1
  shift
  : >"$WORK/output"
  env -i PATH="$WORK/bin:$PATH" HOME="$WORK" DOZO_CI_DIR="$CI" GITHUB_OUTPUT="$WORK/output" \
    GITHUB_REPOSITORY=example/dozo "$@" bash "$R/dozo/mobile/release-ci.sh" "$action" 2>&1
}
last() { tail -n 1 <<<"$1"; }
is600() { [ -n "$(find "$1" -perm 600 2>/dev/null)" ]; }

# --- commit ---
# The newest "successful" run deployed nothing (its jobs were skipped): the one before it counts.
printf '%s\n' "30 $SIDE" "20 $LIVE" "10 $OLD" >"$WORK/runs"
echo 0 >"$WORK/jobs.30"; echo 1 >"$WORK/jobs.20"; echo 1 >"$WORK/jobs.10"
out=$(ci commit); rc=$?
[ "$rc" = 0 ] && [ "$(last "$out")" = "IOS-RELEASE: PASS (the commit to release is ${LIVE:0:12}, the one production runs)" ] || bad "commit: rc=$rc, $out"
grep -qx "sha=$LIVE" "$WORK/output" && grep -qx 'release=true' "$WORK/output" || bad "commit: outputs are $(tr '\n' ' ' <"$WORK/output")"
grep 'workflows/dozo-deploy.yml/runs?branch=main&' "$WORK/gh.calls" | grep -q 'select(.conclusion == "success")' || bad "commit: it did not ask for successful runs on main"
# A jobs call that failed is not a run that deployed nothing: the run stops, and no older commit
# (one production no longer runs) is taken in its place.
rm "$WORK/jobs.30"
out=$(ci commit); rc=$?
[ "$rc" = 2 ] && [[ "$(last "$out")" == "IOS-RELEASE: FAIL (the jobs of dozo-deploy run 30 could not be read,"* ]] || bad "commit, a jobs call that failed: rc=$rc, $out"
[ ! -s "$WORK/output" ] || bad "commit, a jobs call that failed: it went on to $(tr '\n' ' ' <"$WORK/output")"
echo 0 >"$WORK/jobs.30"
# A tag that holds the commit: nothing to do, and not a failure.
g tag ios-v1.0.26 main
out=$(ci commit); rc=$?
[ "$rc" = 0 ] && [[ "$(last "$out")" == "IOS-RELEASE: NOTHING TO DO (production runs ${LIVE:0:12}, which ios-v1.0.26 already released)" ]] || bad "commit, already released: rc=$rc, $out"
grep -qx 'release=false' "$WORK/output" && ! grep -q '^sha=' "$WORK/output" || bad "commit, already released: outputs are $(tr '\n' ' ' <"$WORK/output")"
# A release tag on an older commit does not hold a newer one; another kind of tag never counts.
g tag -d ios-v1.0.26 >/dev/null; g tag ios-v1.0.25 "$OLD"; g tag desktop-v9.9.9 main
out=$(ci commit); rc=$?
[ "$rc" = 0 ] && grep -qx 'release=true' "$WORK/output" || bad "commit, an older release tag: rc=$rc, $out"
# A scheduled run builds only after an upstream sync merged since the newest release tag.
g tag ios-v1.0.26 "$SYNC"
out=$(ci commit); rc=$?
[ "$rc" = 0 ] && [ "$(last "$out")" = "IOS-RELEASE: NOTHING TO DO (no upstream sync merged between ios-v1.0.26 and ${LIVE:0:12}, the commit production runs)" ] &&
  grep -qx 'release=false' "$WORK/output" && ! grep -q '^sha=' "$WORK/output" || bad "commit, no sync since the last release: rc=$rc, $out"
out=$(ci commit GITHUB_EVENT_NAME=workflow_dispatch); rc=$?
[ "$rc" = 0 ] && grep -qx 'release=true' "$WORK/output" || bad "commit, a person's run: it must not wait for a sync: rc=$rc, $out"
g update-ref -d refs/remotes/origin/upstream-main
out=$(ci commit); rc=$?
[ "$rc" = 2 ] && [[ "$(last "$out")" == "IOS-RELEASE: FAIL (${LIVE:0:12} and origin/upstream-main share no commit"* ]] && [ ! -s "$WORK/output" ] || bad "commit, no upstream-main: rc=$rc, $out"
g update-ref refs/remotes/origin/upstream-main up; g tag -d ios-v1.0.26 >/dev/null
# A deployed commit that is not on main, one from before the scripts, no deploy at all, gh down.
echo 1 >"$WORK/jobs.30"
out=$(ci commit); rc=$?
[ "$rc" = 2 ] && [[ "$(last "$out")" == "IOS-RELEASE: FAIL (the deployed commit ${SIDE:0:12} is not on main;"* ]] || bad "commit, not on main: rc=$rc, $out"
echo "10 $OLD" >"$WORK/runs"; g tag -d ios-v1.0.25 >/dev/null
out=$(ci commit); rc=$?
[ "$rc" = 2 ] && [[ "$(last "$out")" == *"from before the release scripts existed"* ]] || bad "commit, before the scripts: rc=$rc, $out"
: >"$WORK/runs"
out=$(ci commit); rc=$?
[ "$rc" = 2 ] && [[ "$(last "$out")" == "IOS-RELEASE: FAIL (no dozo-deploy run has deployed main"* ]] || bad "commit, no deploy: rc=$rc, $out"
: >"$WORK/gh.down"
out=$(ci commit); rc=$?
[ "$rc" = 2 ] && [ ! -s "$WORK/output" ] || bad "commit, gh down: rc=$rc, $out"
rm -f "$WORK/gh.down"

# The stub never runs the jq filter: the job it names must be the one dozo-deploy has.
grep -qx '    name: deploy to production' "$ROOT/.github/workflows/dozo-deploy.yml" && grep -q 'select(.name == "deploy to production" and .conclusion == "success")' "$HERE/release-ci.sh" ||
  bad "commit: dozo-deploy's deploy job is not named as release-ci.sh asks for it"

KEY=$'-----BEGIN PRIVATE KEY-----\nMIGTAgEAMBMGByqGSM49AgEGCCqGSM49AwEHBHkwdwIBAQQg\n-----END PRIVATE KEY-----'
# The first three are the App Store Connect key: all that plan is given.
SECRETS=(DOZO_ASC_KEY_ID=ABCDE12345 DOZO_ASC_ISSUER_ID=01234567-89ab-cdef-0123-456789abcdef
  "DOZO_ASC_KEY_P8=$(printf '%s\n' "$KEY" | base64 | tr -d '\n')" DOZO_APPLE_TEAM_ID=ABCDE12345
  "DOZO_IOS_DIST_CERT_P12=$(printf 'not really a p12' | base64)" DOZO_IOS_DIST_CERT_PASSWORD=p12-pass-word)
ASC=("${SECRETS[@]:0:3}")
TAG=$(g rev-parse --short=12 HEAD)
plan() { printf 'action=%s\nversion=%s\ndetail=%s\n' "$@" >"$WORK/plan"; }
fresh() { : >"$WORK/calls"; : >"$WORK/node.calls"; }

# --- plan ---
# Decided before anything is built. A version on its way: nothing to do, and not a failure.
plan wait "" "1.0.26 is WAITING_FOR_REVIEW"
out=$(ci plan "${ASC[@]}"); rc=$?
[ "$rc" = 0 ] && [ "$(last "$out")" = "IOS-RELEASE: NOTHING TO DO (1.0.26 is WAITING_FOR_REVIEW on the App Store; a second version is not stacked on it)" ] || bad "plan, waiting: rc=$rc, $out"
grep -qx 'build=false' "$WORK/output" && [ ! -e "$CI/plan.conf" ] || bad "plan, waiting: it asked for a build"
# A rejection, or a version a review draft holds with a build of its own: a failure that says what to clear.
plan blocked "" "1.0.26 is READY_FOR_REVIEW (a review draft in App Store Connect holds it with a build of its own: submit that draft or remove the version from it)"
out=$(ci plan GITHUB_ACTIONS=true GITHUB_STEP_SUMMARY="$WORK/summary" "${ASC[@]}"); rc=$?
[ "$rc" = 2 ] && [[ "$(last "$out")" == "IOS-RELEASE: FAIL (1.0.26 is READY_FOR_REVIEW (a review draft"*"remove the version from it) on the App Store: a person has to act"* ]] || bad "plan, blocked: rc=$rc, $out"
grep -q '^::error title=dozo-mobile-ios::IOS-RELEASE: FAIL (1.0.26 is READY_FOR_REVIEW' <<<"$out" && grep -q '^IOS-RELEASE: FAIL (1.0.26 is READY_FOR_REVIEW' "$WORK/summary" || bad "plan, blocked: no annotation, or nothing in the summary"
! grep -q '^build=' "$WORK/output" && [ ! -e "$CI/plan.conf" ] || bad "plan, blocked: it asked for a build"
plan release "" "1.0.25 is live"
out=$(ci plan "${ASC[@]}"); rc=$?
[ "$rc" = 2 ] && [ ! -e "$CI/plan.conf" ] || bad "plan, a plan without a version: rc=$rc, $out"
rm "$WORK/plan"
out=$(ci plan "${ASC[@]}"); rc=$?
[ "$rc" = 2 ] && [[ "$(last "$out")" == "IOS-RELEASE: FAIL ($TAG: App Store Connect did not say what is live; nothing was built)" ]] || bad "plan, App Store Connect down: rc=$rc, $out"
out=$(ci plan "${ASC[@]}" DOZO_ASC_KEY_ID=short); rc=$?
[ "$rc" = 2 ] && grep -q 'FAIL: DOZO_ASC_KEY_ID ' <<<"$out" || bad "plan, a bad key id: rc=$rc, $out"
# A release: the version and one build number for every step after it.
plan release 1.0.26 "1.0.25 is live"
out=$(ci plan "${ASC[@]}"); rc=$?
[ "$rc" = 0 ] && grep -qx 'build=true' "$WORK/output" || bad "plan: rc=$rc, $out"
NUMBER=$(sed -n 's/^NUMBER=//p' "$CI/plan.conf" 2>/dev/null)
[[ $NUMBER =~ ^[0-9]{10}$ ]] && grep -qx 'VERSION=1.0.26' "$CI/plan.conf" || bad "plan: the plan is $(tr '\n' ' ' <"$CI/plan.conf")"
! grep -qE 'MIGTAgEA|01234567-89ab|ABCDE12345' <<<"$out" || bad "plan: a value was printed: $out"
# However it ended, the key is not a file any more: the next step installs other people's code.
[ ! -e "$CI/AuthKey.p8" ] || bad "plan: the key file was left for the steps after it"
plan wait "" "1.0.26 is IN_REVIEW"; ci plan "${ASC[@]}" >/dev/null
[ ! -e "$CI/AuthKey.p8" ] || bad "plan, waiting: the key file was left"
rm "$WORK/plan"; ci plan "${ASC[@]}" >/dev/null
[ ! -e "$CI/AuthKey.p8" ] || bad "plan, failed: the key file was left"

# --- prepare ---
# The dependencies and the native project, for the planned build and with nothing to steal:
# whatever the step's environment held, build.sh sees no secret.
fresh
echo 'echo "[mobile] prepare PASS"' >"$WORK/build.prepare"
out=$(ci prepare "${SECRETS[@]}"); rc=$?
[ "$rc" = 0 ] && [ "$(tr '\n' ' ' <"$WORK/calls")" = "prepare " ] || bad "prepare: rc=$rc, $out"
for want in DOZO_IOS_VERSION=1.0.26 "DOZO_IOS_BUILD_NUMBER=$NUMBER" DOZO_MOBILE_STAGE_READY=1; do
  grep -qx "$want" "$WORK/env.prepare" || bad "prepare: build.sh prepare did not get $want"
done
! grep -qE 'DOZO_ASC|DOZO_APPLE|DOZO_IOS_DIST|MIGTAgEA|p12-pass-word' "$WORK/env.prepare" || bad "prepare: build.sh saw a secret"
echo 'exit 2' >"$WORK/build.prepare"
out=$(ci prepare); rc=$?
[ "$rc" = 2 ] && [[ "$(last "$out")" == "IOS-RELEASE: FAIL ($TAG as 1.0.26 ($NUMBER): build.sh prepare failed"*"nothing was signed or uploaded)" ]] || bad "prepare failed: rc=$rc, $out"
# With a key or the keychain on the machine it refuses: it would not be the step it is meant to be.
echo 'echo "[mobile] prepare PASS"' >"$WORK/build.prepare"
for left in AuthKey.p8 signing.keychain-db; do
  fresh; : >"$CI/$left"
  out=$(ci prepare); rc=$?
  [ "$rc" = 2 ] && grep -q 'prepare runs before setup' <<<"$out" && [ ! -s "$WORK/calls" ] || bad "prepare with $left there: rc=$rc, $out"
  rm "$CI/$left"
done
rm -rf "$CI"
out=$(ci prepare); rc=$?
[ "$rc" = 2 ] && grep -q 'run plan first' <<<"$out" || bad "prepare without a plan: rc=$rc, $out"

# --- setup ---
out=$(ci setup GITHUB_ACTIONS=true "${SECRETS[@]}"); rc=$?
[ "$rc" = 0 ] || bad "setup: rc=$rc, $out"
[ "$(cat "$CI/AuthKey.p8" 2>/dev/null)" = "$KEY" ] && is600 "$CI/AuthKey.p8" || bad "setup: the key file is not the key, or not 0600"
is600 "$CI/release.conf" && [ "$(sort "$CI/release.conf" | tr '\n' ' ')" = "DOZO_APPLE_TEAM_ID=ABCDE12345 DOZO_ASC_ISSUER_ID=01234567-89ab-cdef-0123-456789abcdef DOZO_ASC_KEY_ID=ABCDE12345 " ] || bad "setup: the settings are $(cat "$CI/release.conf" 2>/dev/null)"
[ ! -e "$CI/cert.p12" ] || bad "setup: the .p12 was left on disk"
[ -f "$CI/signing.keychain-db" ] && grep -q "^import $CI/cert.p12 -k $CI/signing.keychain-db -f pkcs12 -x " "$WORK/security.calls" || bad "setup: the certificate did not go into the run's own keychain"
grep -q '^set-key-partition-list ' "$WORK/security.calls" || bad "setup: codesign would wait for a dialog"
! grep -qE 'login\.keychain|default-keychain|list-keychains' "$WORK/security.calls" || bad "setup: it touched the user's keychains"
# The holder's name is masked; no secret's value is printed.
grep -qx '::add-mask::Example Holder' <<<"$out" || bad "setup: the identity's holder is not masked: $out"
! grep -qE 'MIGTAgEA|p12-pass-word|01234567-89ab|ABCDE12345$' <<<"$(grep -v '^::add-mask::' <<<"$out")" || bad "setup: a value was printed: $out"
# The key as the file's text, not its base64.
rm -rf "$CI"
out=$(ci setup "${SECRETS[@]}" "DOZO_ASC_KEY_P8=$KEY"); rc=$?
[ "$rc" = 0 ] && [ "$(cat "$CI/AuthKey.p8" 2>/dev/null)" = "$KEY" ] || bad "setup, key as text: rc=$rc, $out"
# Each bad value stops it, naming the secret and never its value.
for case in "DOZO_ASC_KEY_ID=short" "DOZO_ASC_ISSUER_ID=nope" "DOZO_APPLE_TEAM_ID=lower12345" "DOZO_ASC_KEY_P8=bm90IGEga2V5" "DOZO_IOS_DIST_CERT_P12="; do
  rm -rf "$CI"
  out=$(ci setup "${SECRETS[@]}" "$case"); rc=$?
  [ "$rc" = 2 ] && grep -q "FAIL: ${case%%=*} " <<<"$out" || bad "setup, $case: rc=$rc, $out"
  [ ! -e "$CI/release.conf" ] && [ ! -e "$CI/cert.p12" ] || bad "setup, $case: it went on"
done
rm -rf "$CI"; : >"$WORK/bad.password"
out=$(ci setup "${SECRETS[@]}"); rc=$?
[ "$rc" = 2 ] && grep -q 'FAIL: DOZO_IOS_DIST_CERT_PASSWORD does not open' <<<"$out" && [ ! -e "$CI/cert.p12" ] || bad "setup, wrong password: rc=$rc, $out"
rm -rf "$CI" "$WORK/bad.password"; : >"$WORK/no.identity"
out=$(ci setup "${SECRETS[@]}"); rc=$?
[ "$rc" = 2 ] && grep -q 'no valid distribution identity' <<<"$out" && [ ! -e "$CI/release.conf" ] || bad "setup, an expired certificate: rc=$rc, $out"
rm -rf "$CI" "$WORK/no.identity"; : >"$WORK/two.certificates"
out=$(ci setup "${SECRETS[@]}"); rc=$?
[ "$rc" = 2 ] && grep -q 'more than one distribution certificate' <<<"$out" && [ ! -e "$CI/release.conf" ] || bad "setup, two certificates: rc=$rc, $out"
rm -rf "$CI" "$WORK/two.certificates"

# --- run ---
out=$(ci run); rc=$?
[ "$rc" = 2 ] && grep -q 'run setup first' <<<"$out" || bad "run without setup: rc=$rc, $out"
ci setup "${SECRETS[@]}" >/dev/null
out=$(ci run); rc=$?
[ "$rc" = 2 ] && grep -q 'run plan first' <<<"$out" || bad "run without a plan: rc=$rc, $out"
printf 'VERSION=1.0.26\nNUMBER=%s\n' "$NUMBER" >"$CI/plan.conf"
echo 'echo "[mobile] archive PASS"' >"$WORK/build.archive"
echo 'echo "[mobile] upload PASS"' >"$WORK/build.upload"
echo 0 >"$WORK/submit.rc"

# A release: archive and upload of the prepared build, then the submission of that build.
fresh
out=$(ci run "${SECRETS[@]}"); rc=$?
[ "$rc" = 0 ] && [ "$(last "$out")" = "IOS-RELEASE: PASS ($TAG is 1.0.26 ($NUMBER), submitted for App Review and released when approved)" ] || bad "run: rc=$rc, $out"
[ "$(tr '\n' ' ' <"$WORK/calls")" = "archive upload " ] || bad "run: build.sh was called as: $(tr '\n' ' ' <"$WORK/calls")"
grep -qx "submit 1.0.26 $NUMBER" "$WORK/node.calls" || bad "run: the build submitted is not the build planned ($NUMBER): $(cat "$WORK/node.calls")"
for want in DOZO_IOS_VERSION=1.0.26 "DOZO_IOS_BUILD_NUMBER=$NUMBER" DOZO_IOS_PREPARED=1 DOZO_MOBILE_STAGE_READY=1 \
  "DOZO_IOS_KEYCHAIN=$CI/signing.keychain-db" "DOZO_ASC_KEY_P8=$CI/AuthKey.p8" DOZO_ASC_KEY_ID=ABCDE12345 DOZO_APPLE_TEAM_ID=ABCDE12345; do
  grep -qx "$want" "$WORK/env.archive" || bad "run: build.sh archive did not get $want"
done
# The key reaches build.sh as a file's path, the certificate not at all, whatever the step's environment held.
! grep -qE 'MIGTAgEA|DOZO_IOS_DIST_CERT' "$WORK/env.archive" || bad "run: build.sh saw the key's text or the certificate"
grep -qx 'released=true' "$WORK/output" && grep -qx 'version=1.0.26' "$WORK/output" || bad "run: outputs are $(tr '\n' ' ' <"$WORK/output")"

# build.sh skips with exit 0 when a value is missing: that is not a pass, and nothing is uploaded.
fresh
echo 'echo "[mobile] archive skipped: not set: DOZO_ASC_KEY_ID"' >"$WORK/build.archive"
out=$(ci run); rc=$?
[ "$rc" = 2 ] && [[ "$(last "$out")" == *"build.sh archive failed; nothing was uploaded)" ]] && [ "$(tr '\n' ' ' <"$WORK/calls")" = "archive " ] || bad "run, archive skipped: rc=$rc, $out"
# A failed archive shows the end of Xcode's log; a failed upload submits nothing.
fresh
mkdir -p "$R/dozo/mobile/.build"
printf 'echo "error: no profile for the widget" >"%s/dozo/mobile/.build/archive.log"; exit 2\n' "$R" >"$WORK/build.archive"
out=$(ci run); rc=$?
[ "$rc" = 2 ] && grep -q 'error: no profile for the widget' <<<"$out" || bad "run, archive failed: rc=$rc, $out"
fresh
echo 'echo "[mobile] archive PASS"' >"$WORK/build.archive"
echo 'exit 2' >"$WORK/build.upload"
out=$(ci run); rc=$?
[ "$rc" = 2 ] && [[ "$(last "$out")" == *"build.sh upload failed; nothing was submitted)" ]] && ! grep -q submit "$WORK/node.calls" || bad "run, upload failed: rc=$rc, $out"
# Uploaded but not submitted: a failure that says the next run starts over, and no release is recorded.
fresh
echo 'echo "[mobile] upload PASS"' >"$WORK/build.upload"
echo 2 >"$WORK/submit.rc"
out=$(ci run); rc=$?
[ "$rc" = 2 ] && [[ "$(last "$out")" == *"uploaded to TestFlight but not submitted for review; the next run builds and submits again)" ]] || bad "run, submission failed: rc=$rc, $out"
! grep -q released "$WORK/output" || bad "run, submission failed: a release was recorded"
# Submitted, and App Store Connect did not show it in time (exit 3): the release went out, so it
# is recorded and the run is green with a warning. Red and untagged, the next run would release
# the same commit again as the next version.
fresh
echo 3 >"$WORK/submit.rc"
out=$(ci run GITHUB_ACTIONS=true); rc=$?
[ "$rc" = 0 ] && [[ "$(last "$out")" == "IOS-RELEASE: PASS ($TAG is 1.0.26 ($NUMBER), submitted for App Review; WARNING: App Store Connect did not show it waiting for review"* ]] || bad "run, submitted and not seen: rc=$rc, $out"
grep -qx 'released=true' "$WORK/output" && grep -qx 'version=1.0.26' "$WORK/output" || bad "run, submitted and not seen: no release was recorded"
grep -q '^::warning title=dozo-mobile-ios::1.0.26 was submitted' <<<"$out" || bad "run, submitted and not seen: no warning annotation"

# --- cleanup ---
mkdir -p "$R/dozo/mobile/.build/profiles" "$R/dozo/mobile/.build/asc.abc" "$WORK/installed"
: >"$WORK/installed/one.mobileprovision"; : >"$WORK/installed/a persons own.mobileprovision"
echo "$WORK/installed/one.mobileprovision" >"$R/dozo/mobile/.build/profiles/installed"
: >"$CI/someone-elses-file"
ci cleanup >/dev/null; rc=$?
[ "$rc" = 0 ] || bad "cleanup: rc=$rc"
[ "$(ls "$CI")" = someone-elses-file ] || bad "cleanup: left in the run's folder: $(ls "$CI" | tr '\n' ' ')"
[ ! -e "$R/dozo/mobile/.build/asc.abc" ] && [ ! -e "$R/dozo/mobile/.build/profiles" ] || bad "cleanup: a key copy or the profiles stayed in .build"
[ "$(ls "$WORK/installed")" = "a persons own.mobileprovision" ] || bad "cleanup: it did not remove exactly the profiles the build installed"
ci cleanup >/dev/null || bad "cleanup twice: it failed with nothing left to remove"
out=$(ci nonsense); [ $? = 64 ] || bad "usage: a wrong action did not exit 64: $out"

# --- the workflow ---
# What keeps the Apple secrets where they belong; a change here is a decision, not a cleanup.
wf=$(grep -v '^ *#' "$WORKFLOW" 2>/dev/null) || bad "workflow: $WORKFLOW is missing"
! grep -q 'pull_request' <<<"$wf" || bad "workflow: it must never run for a pull request"
[ "$(sed -n '/^on:$/,/^permissions:/p' <<<"$wf" | grep -cE '^  [a-z_]+:')" = 2 ] && grep -qx '  schedule:' <<<"$wf" && grep -qx '  workflow_dispatch:' <<<"$wf" || bad "workflow: its triggers are not exactly a schedule and a person's run"
grep -qE "^    - cron: \"[0-9]+ [0-9]+ 4 \* \*\"$" <<<"$wf" || bad "workflow: the schedule is not the 4th of a month, after the monthly sync"
[ "$(grep -c '^    - cron: ' <<<"$wf")" = 1 ] || bad "workflow: more than one schedule"
grep -qx 'permissions: {}' <<<"$wf" || bad "workflow: the top-level permissions are not empty"
grep -qx '  cancel-in-progress: false' <<<"$wf" || bad "workflow: a running release could be cancelled by a newer one"
# Once as the first job's `if`, once in the concurrency group: a run that is skipped must not take the release group.
COND="github.ref == 'refs/heads/main' && (github.event_name == 'workflow_dispatch' || vars.DOZO_AUTO_IOS_RELEASE == 'on')"
grep -qxF "    if: $COND" <<<"$wf" || bad "workflow: the first job does not wait for main and DOZO_AUTO_IOS_RELEASE=on (or a person's run)"
grep -qF "  group: \${{ ($COND) && 'dozo-mobile-ios' || " <<<"$wf" || bad "workflow: the concurrency group and the first job's condition differ"
[ "$(grep -c 'uses: actions/checkout@' <<<"$wf")" = "$(grep -c '^          persist-credentials: false$' <<<"$wf")" ] || bad "workflow: a checkout leaves its token in .git/config"
[ "$(grep -c '^    environment: mobile-release$' <<<"$wf")" = 1 ] || bad "workflow: exactly one job may use the mobile-release environment"
! grep 'uses:' <<<"$wf" | grep -qvE 'uses: [^@ ]+@[0-9a-f]{40} # v[0-9]' || bad "workflow: an action is not pinned to a full commit with its version"
release=$(sed -n '/^  release:$/,/^  tag:$/p' <<<"$wf")
# step <name>: that step of the release job.
step() { awk -v name="      - name: $1" '$0 == name { on = 1; print; next } on && /^      - / { exit } on' <<<"$release"; }
[ "$(grep -c 'secrets\.' <<<"$wf")" = "$(grep -c 'secrets\.' <<<"$release")" ] || bad "workflow: a job other than the release job reads a secret"
grep -qx '          ref: ${{ needs.commit.outputs.sha }}' <<<"$release" || bad "workflow: the job with the secrets does not build the commit production runs"
grep -qx "    if: needs.commit.outputs.release == 'true'" <<<"$release" || bad "workflow: the release job does not wait for a commit to release"
# The first step names a missing secret; the last removes the key and the keychain however the job ends.
first=$(sed -n '/^    steps:$/,$p' <<<"$release" | sed -n '2p')
[ "$first" = "      - name: Require the release secrets" ] || bad "workflow: the release job's first step is not the check for missing secrets"
for name in DOZO_ASC_KEY_ID DOZO_ASC_ISSUER_ID DOZO_ASC_KEY_P8 DOZO_APPLE_TEAM_ID DOZO_IOS_DIST_CERT_P12 DOZO_IOS_DIST_CERT_PASSWORD; do
  # The App Store Connect key also goes to plan, which runs before anything is installed.
  case $name in DOZO_ASC_*) uses=3 ;; *) uses=2 ;; esac
  [ "$(grep -c "^          $name: \${{ secrets.$name }}$" <<<"$release")" = "$uses" ] || bad "workflow: $name is not checked first and handed to setup (the key: to plan as well), and to nothing else"
  grep -A2 '          for name in ' <<<"$release" | grep -qw "$name" || bad "workflow: the first step does not check $name"
  step "Write the key, the settings and the keychain" | grep -q "secrets.$name " || bad "workflow: setup does not get $name"
done
# Other people's install scripts run before the identity is there: plan (the key only), prepare
# (no secret at all), then setup and run, each only when plan asked for a build.
[ "$(grep -oE 'release-ci\.sh (plan|prepare|setup|run|cleanup)$' <<<"$release" | cut -d' ' -f2 | tr '\n' ' ')" = "plan prepare setup run cleanup " ] || bad "workflow: the release job's steps are not plan, prepare, setup, run, cleanup in that order"
[ "$(step "Ask the App Store what to release" | grep -c 'secrets\.')" = 3 ] && ! step "Ask the App Store what to release" | grep -qE 'TEAM_ID|DIST_CERT' || bad "workflow: plan gets more than the App Store Connect key"
prepare=$(step "Install and generate the project, before any key is here")
grep -q 'release-ci.sh prepare$' <<<"$prepare" && ! grep -qE 'secrets\.|env:' <<<"$prepare" || bad "workflow: the step that installs other people's code has a secret or an environment of its own"
! sed -n '/^  release:$/,/^    steps:$/p' <<<"$release" | grep -q '^    env:' || bad "workflow: the release job has an environment every step sees"
[ "$(grep -c "^        if: steps.plan.outputs.build == 'true'$" <<<"$release")" = 3 ] || bad "workflow: prepare, setup and run do not each wait for plan to ask for a build"
grep -B3 'release-ci.sh cleanup' <<<"$release" | grep -qx '        if: always()' || bad "workflow: the key and the keychain are not removed when the job fails"
sed -n '/^  release:$/,/^    steps:$/p' <<<"$release" | grep -A1 '^    permissions:$' | grep -qx '      contents: read' || bad "workflow: the job with the secrets may do more than read the repository"
# The one job that may write (a tag) has no secret, no environment and runs nothing of the repository.
tag=$(sed -n '/^  tag:$/,/^  retry:$/p' <<<"$wf")
grep -qx "    if: always() && needs.release.outputs.released == 'true'" <<<"$tag" || bad "workflow: a submitted release is not tagged when a later step of its job failed"
! grep -qE 'checkout|environment:|release-ci|build\.sh' <<<"$tag" || bad "workflow: the tag job checks out or runs the repository, or has an environment"
[ "$(grep -c 'contents: write' <<<"$wf")" = 1 ] && grep -q 'contents: write' <<<"$tag" || bad "workflow: a job other than the tag job may write to the repository"
# script <job>: the inline script of a job that has one, as the runner runs it (bash -e).
script() { sed -n "/^  $1:\$/,\$p" "$WORKFLOW" | awk '/^  [a-z]+:$/ && n++ { exit } on && /^          / { print substr($0, 11); next } on && NF { on = 0 } /^        run: \|$/ { on = 1 }' >"$WORK/$1.sh"; }
inline() {
  local job=$1
  shift
  : >"$WORK/gh.calls"; : >"$WORK/summary"
  env -i PATH="$WORK/bin:$PATH" GITHUB_REPOSITORY=example/dozo GITHUB_RUN_ID=77 GITHUB_STEP_SUMMARY="$WORK/summary" "$@" bash -e "$WORK/$job.sh" 2>&1
}
script tag
out=$(inline tag VERSION=1.0.26 SHA="$LIVE"); rc=$?
[ "$rc" = 0 ] && grep -q "refs/tags/ios-v1.0.26 -f sha=$LIVE" "$WORK/gh.calls" && grep -qx "ios-v1.0.26 is ${LIVE:0:12}" "$WORK/summary" || bad "tag: rc=$rc, $out"
# The tag could not be written: the next run would release the same commit again, so the failure
# gives the person the command that prevents it.
: >"$WORK/gh.down"
out=$(inline tag VERSION=1.0.26 SHA="$LIVE"); rc=$?
[ "$rc" = 2 ] && grep -qF "releases the same commit again as the next version: git tag ios-v1.0.26 $LIVE && git push origin ios-v1.0.26" "$WORK/summary" && grep -q '^::error title=dozo-mobile-ios::1.0.26 was submitted for review, but the tag' <<<"$out" || bad "tag, not written: rc=$rc, $out"
rm "$WORK/gh.down"
out=$(inline tag VERSION= SHA="$LIVE"); [ $? = 2 ] && [ ! -s "$WORK/gh.calls" ] || bad "tag without a version: $out"

# --- the retry job ---
# A hosted macOS runner that never came leaves the release job with no runner and no step ("0 0"
# from the job's filter). Only then the workflow is started again, and at most three times.
retry=$(sed -n '/^  retry:$/,$p' <<<"$wf")
script retry
started() { grep -c '/dispatches ' "$WORK/gh.calls"; }
echo "0 0" >"$WORK/jobs.77"
out=$(inline retry ATTEMPT=1); rc=$?
[ "$rc" = 0 ] && [ "$(started)" = 1 ] && grep -qF 'actions/workflows/dozo-mobile-ios.yml/dispatches -f ref=main -f inputs[attempt]=2' "$WORK/gh.calls" || bad "retry, no runner: rc=$rc, $out, $(cat "$WORK/gh.calls")"
out=$(inline retry ATTEMPT=2); rc=$?
[ "$rc" = 0 ] && grep -qF 'inputs[attempt]=3' "$WORK/gh.calls" || bad "retry, no runner, second try: rc=$rc, $out"
out=$(inline retry ATTEMPT=3); rc=$?
[ "$rc" = 2 ] && [ "$(started)" = 0 ] && grep -q 'No hosted macOS runner took the release job in 3 tries' "$WORK/summary" || bad "retry, the third try: rc=$rc, $out"
# A step ran (a build that failed, an upload that may have gone out): never again. Nor when the
# job cannot be found or read, or the try is not a number.
for ran in "25 0" "25 9" "0 4" ""; do
  echo "$ran" >"$WORK/jobs.77"
  out=$(inline retry ATTEMPT=1); rc=$?
  [ "$rc" = 0 ] && [ "$(started)" = 0 ] || bad "retry, the job is '$ran': rc=$rc, $out"
done
rm "$WORK/jobs.77"
out=$(inline retry ATTEMPT=1); rc=$?
[ "$rc" = 2 ] && [ "$(started)" = 0 ] || bad "retry, the job could not be read: rc=$rc, $out"
echo "0 0" >"$WORK/jobs.77"
for attempt in "" 0 x 12 "1; true"; do
  out=$(inline retry "ATTEMPT=$attempt"); rc=$?
  [ "$rc" = 2 ] && [ ! -s "$WORK/gh.calls" ] || bad "retry, try '$attempt': rc=$rc, $out"
done
# The stub does not run the filter: the job it names is the release job, and it reads this run's last try.
grep -qx '    name: build, upload, submit for review' <<<"$release" && grep -qF 'select(.name == "build, upload, submit for review") | "\(.runner_name // "" | length) \(.steps | length)"' <<<"$retry" &&
  grep -qF 'actions/runs/$GITHUB_RUN_ID/jobs?filter=latest' <<<"$retry" || bad "retry: it does not read the runner and the steps of this run's release job"
# It may start a workflow and nothing else, has no secret and no environment and runs nothing of
# the repository; a run a person cancelled is left alone; the try comes from the run's own input.
grep -A1 '^    permissions:$' <<<"$retry" | grep -qx '      actions: write' && [ "$(grep -c 'actions: write' <<<"$wf")" = 1 ] && [ "$(grep -cE '^      [a-z-]+: (read|write)$' <<<"$retry")" = 1 ] || bad "retry: its permissions are not exactly actions: write, or another job has it"
! grep -qE 'checkout|environment:|secrets\.|release-ci|build\.sh|uses:' <<<"$retry" || bad "retry: it checks out or runs the repository, uses an action, or has a secret or an environment"
# GitHub cancels a job no runner took; a job the environment's rules turned away fails instead.
grep -qxF "    if: \${{ !cancelled() && needs.commit.outputs.release == 'true' && needs.release.result == 'cancelled' }}" <<<"$retry" || bad "retry: it does not wait for a release job GitHub cancelled in a run nobody cancelled"
grep -qxF "          ATTEMPT: \${{ inputs.attempt || '1' }}" <<<"$retry" && [ "$(sed -n '/^  workflow_dispatch:$/,/^permissions:/p' <<<"$wf" | grep -c '^      attempt:$')" = 1 ] || bad "retry: the try is not the workflow's attempt input"

# --- the pull-request build ---
# A change to the release's scripts or workflow is built and rehearsed on a pull request.
sim=$(sed -n '/^  pull_request:$/,/^permissions:/p' "$ROOT/.github/workflows/dozo-mobile-ios-sim.yml")
for path in dozo/mobile/build.sh 'dozo/mobile/ios-*' 'dozo/mobile/release-ci*' .github/workflows/dozo-mobile-ios.yml .github/workflows/dozo-mobile-ios-sim.yml; do
  grep -qxF "      - $path" <<<"$sim" || bad "dozo-mobile-ios-sim does not run for a change to $path"
done

# --- build.sh ---
# manual_signing and on_exit as build.sh has them, with stubs for security (the user's search list
# and the identities on it), openssl and ruby; HOME is the build's own, HOST_HOME the user's.
{
  echo 'set -euo pipefail'
  echo 'KEYDIR="" PROFILES="" SIGN_SHA1="" SEARCH_BEFORE="" XCODE_HOME="" HERE=/nowhere APP=/nowhere OUT=/nowhere'
  echo 'say() { echo "[mobile] $*"; }; die() { echo "FAILED: $1"; exit 2; }'
  echo 'ruby() { exit 7; }'
  sed -n '/^on_exit() {$/,/^}$/p;/^manual_signing() {$/,/^}$/p' "$HERE/build.sh"
  echo 'trap on_exit EXIT; manual_signing'
} >"$WORK/signing.sh"
mkdir -p "$WORK/sign"
cat >"$WORK/sign/security" <<STUB
#!/usr/bin/env bash
echo "HOME=\$HOME \$*" >>"$WORK/sign.calls"
case "\$1 \${2:-} \${3:-} \${4:-}" in
  "list-keychains -d user -s") ;;
  "list-keychains -d user ") [ "\$HOME" = /host ] && echo '    "/host/Library/Keychains/login.keychain-db"' ;;
  find-certificate*) [ -f "$WORK/no.cert" ] || echo pem ;;
  find-identity*) [ "\$HOME" = /host ] || exit 0
    printf '  1) %s "Apple Distribution: Someone Else (ZZZZZ99999)"\n' 1111111111111111111111111111111111111111
    [ ! -f "$WORK/identity" ] || printf '  2) %s "Apple Distribution: Example Holder (ABCDE12345)"\n' "\$(cat "$WORK/identity")"
    echo "     \$((1 + \$([ -f "$WORK/identity" ] && echo 1 || echo 0))) valid identities found" ;;
esac
STUB
cat >"$WORK/sign/openssl" <<STUB
#!/usr/bin/env bash
[ "\$(cat)" = pem ] || exit 1
case "\$*" in *-serial*) echo serial=0A1B ;; *-sha1*) echo "sha1 Fingerprint=AB:CD:EF:01:23:45:67:89:AB:CD:EF:01:23:45:67:89:AB:CD:EF:01" ;; esac
STUB
chmod +x "$WORK/sign"/*
SHA=ABCDEF0123456789ABCDEF0123456789ABCDEF01
signing() { : >"$WORK/sign.calls"; env -i PATH="$WORK/sign:$PATH" HOME="$WORK/tc-home" HOST_HOME=/host DOZO_IOS_KEYCHAIN="$WORK/kc" bash "$WORK/signing.sh" 2>&1; }
: >"$WORK/kc"
# A keychain without a distribution certificate: build.sh says so. Its options (set -euo pipefail)
# end it at the first failing assignment, before the line that explains.
: >"$WORK/no.cert"
out=$(signing); rc=$?
[ "$rc" = 2 ] && [ "$out" = "FAILED: DOZO_IOS_KEYCHAIN holds no distribution certificate" ] || bad "build.sh, a keychain without a certificate: rc=$rc, $out"
rm "$WORK/no.cert"
# The search list xcodebuild reads is the user's own: under the build's HOME it is empty and cannot
# be set (a macOS runner: "No certificate for team ... matching <SHA-1> found"). The run's keychain
# goes first on the user's list, the identity must be valid there, and the list is put back.
out=$(signing); rc=$?
[ "$rc" = 2 ] && [ "$(tail -n 1 <<<"$out")" = "FAILED: xcodebuild will not find the signing identity $SHA: the keychain search list shows 1 valid signing identities, not this one" ] || bad "build.sh, an identity xcodebuild cannot find: rc=$rc, $out"
echo "$SHA" >"$WORK/identity"
out=$(signing); rc=$?
[ "$rc" = 2 ] && grep -qx "\[mobile\] signing identity $SHA: valid on the keychain search list (2 valid identities)" <<<"$out" || bad "build.sh, a valid identity: rc=$rc, $out"
grep -qx "HOME=/host list-keychains -d user -s $WORK/kc /host/Library/Keychains/login.keychain-db" "$WORK/sign.calls" || bad "build.sh: the run's keychain was not put first on the user's own search list: $(cat "$WORK/sign.calls")"
[ "$(grep 'list-keychains -d user -s' "$WORK/sign.calls" | tail -n 1)" = "HOME=/host list-keychains -d user -s /host/Library/Keychains/login.keychain-db" ] || bad "build.sh: the user's search list was not put back: $(cat "$WORK/sign.calls")"
grep -qx 'HOME=/host find-identity -v -p codesigning' "$WORK/sign.calls" || bad "build.sh: the identity was not looked for on the user's search list"
rm "$WORK/identity"
# xcodebuild archives and exports with the HOME whose list holds the keychain.
[ "$(grep -c 'HOME="${XCODE_HOME:-$HOME}" xcodebuild ' "$HERE/build.sh")" = 2 ] && grep -qx '  XCODE_HOME=$HOST_HOME' "$HERE/build.sh" || bad "build.sh: xcodebuild does not archive and export with the user's HOME when it signs by hand"
grep -qx 'set -euo pipefail' "$HERE/build.sh" || bad "build.sh: its options are not the ones this test runs manual_signing with"
# The wrapper runs in LC_ALL=C, which wins over LANG: the build sets both, or CocoaPods stops
# ("Unicode Normalization not appropriate for ASCII-8BIT").
out=$(env -i PATH="$PATH" LC_ALL=C bash -c "TC=$WORK/tc API_URL=a RELAY_URL=b; $(sed -n '/^seal() {$/,/^}$/p' "$HERE/build.sh"); seal; echo \"\$LC_ALL \$LANG\"" 2>&1)
[ "$out" = "en_US.UTF-8 en_US.UTF-8" ] || bad "build.sh: the build's locale under a caller's LC_ALL=C is: $out"
grep -qx 'export LC_ALL=C' "$HERE/release-ci.sh" || bad "release-ci.sh no longer sets LC_ALL=C: the case above is not the one it makes"

[ "$FAILED" -eq 0 ] && echo "[ios.test] PASS"
exit "$FAILED"

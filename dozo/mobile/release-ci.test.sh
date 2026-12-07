#!/usr/bin/env bash
# Offline checks of the unattended iOS release (release-ci.sh and .github/workflows/dozo-mobile-ios.yml).
# release-ci.sh runs from a scratch repository beside a stub build.sh, with stubs for gh (the
# dozo-deploy runs), node (ios-release.mjs, which ios-release.test.mjs covers) and macOS's security;
# no Apple account, no network, no Mac. Run by `gate.sh olc`.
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

# gh: the successful dozo-deploy runs, newest first, and how many deploy jobs of each succeeded.
cat >"$WORK/bin/gh" <<STUB
#!/usr/bin/env bash
echo "\$*" >>"$WORK/gh.calls"
[ ! -f "$WORK/gh.down" ] || exit 1
case "\$2" in
  */workflows/dozo-deploy.yml/runs\?*) cat "$WORK/runs" ;;
  */actions/runs/*/jobs\?*) id=\${2#*/actions/runs/}; cat "$WORK/jobs.\${id%%/*}" ;;
  *) exit 1 ;;
esac
STUB
# node: ios-release.mjs. `plan` prints $WORK/plan; `submit` ends as $WORK/submit.rc says.
cat >"$WORK/bin/node" <<STUB
#!/usr/bin/env bash
shift
echo "\$*" >>"$WORK/node.calls"
case "\$1" in plan) cat "$WORK/plan" ;; submit) exit "\$(cat "$WORK/submit.rc")" ;; esac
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
grep -q 'workflows/dozo-deploy.yml/runs?branch=main&status=success' "$WORK/gh.calls" || bad "commit: it did not ask for successful runs on main"
# A tag that holds the commit: nothing to do, and not a failure.
g tag ios-v1.0.26 main
out=$(ci commit); rc=$?
[ "$rc" = 0 ] && [[ "$(last "$out")" == "IOS-RELEASE: NOTHING TO DO (production runs ${LIVE:0:12}, which ios-v1.0.26 already released)" ]] || bad "commit, already released: rc=$rc, $out"
grep -qx 'release=false' "$WORK/output" && ! grep -q '^sha=' "$WORK/output" || bad "commit, already released: outputs are $(tr '\n' ' ' <"$WORK/output")"
# A release tag on an older commit does not hold a newer one; another kind of tag never counts.
g tag -d ios-v1.0.26 >/dev/null; g tag ios-v1.0.25 "$OLD"; g tag desktop-v9.9.9 main
out=$(ci commit); rc=$?
[ "$rc" = 0 ] && grep -qx 'release=true' "$WORK/output" || bad "commit, an older release tag: rc=$rc, $out"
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

# --- setup ---
KEY=$'-----BEGIN PRIVATE KEY-----\nMIGTAgEAMBMGByqGSM49AgEGCCqGSM49AwEHBHkwdwIBAQQg\n-----END PRIVATE KEY-----'
SECRETS=(DOZO_ASC_KEY_ID=ABCDE12345 DOZO_ASC_ISSUER_ID=01234567-89ab-cdef-0123-456789abcdef
  DOZO_APPLE_TEAM_ID=ABCDE12345 "DOZO_ASC_KEY_P8=$(printf '%s\n' "$KEY" | base64 | tr -d '\n')"
  "DOZO_IOS_DIST_CERT_P12=$(printf 'not really a p12' | base64)" DOZO_IOS_DIST_CERT_PASSWORD=p12-pass-word)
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
TAG=$(g rev-parse --short=12 HEAD)
plan() { printf 'action=%s\nversion=%s\ndetail=%s\n' "$@" >"$WORK/plan"; : >"$WORK/calls"; : >"$WORK/node.calls"; }
echo 'echo "[mobile] archive PASS"' >"$WORK/build.archive"
echo 'echo "[mobile] upload PASS"' >"$WORK/build.upload"
echo 0 >"$WORK/submit.rc"

# A version on its way: nothing is built, and it is not a failure. A rejection is one.
plan wait "" "1.0.26 is WAITING_FOR_REVIEW"
out=$(ci run); rc=$?
[ "$rc" = 0 ] && [ "$(last "$out")" = "IOS-RELEASE: NOTHING TO DO (1.0.26 is WAITING_FOR_REVIEW on the App Store; a second version is not stacked on it)" ] || bad "run, waiting: rc=$rc, $out"
[ ! -s "$WORK/calls" ] && ! grep -q released "$WORK/output" || bad "run, waiting: it built or reported a release"
plan blocked "" "1.0.26 is REJECTED"
out=$(ci run GITHUB_ACTIONS=true GITHUB_STEP_SUMMARY="$WORK/summary"); rc=$?
[ "$rc" = 2 ] && [[ "$(last "$out")" == "IOS-RELEASE: FAIL (1.0.26 is REJECTED on the App Store: a person has to act"* ]] || bad "run, rejected: rc=$rc, $out"
[ ! -s "$WORK/calls" ] || bad "run, rejected: it built"
grep -q '^::error title=dozo-mobile-ios::IOS-RELEASE: FAIL (1.0.26 is REJECTED' <<<"$out" && grep -q '^IOS-RELEASE: FAIL (1.0.26 is REJECTED' "$WORK/summary" || bad "run, rejected: no annotation, or nothing in the summary"
plan release "" "1.0.25 is live"
out=$(ci run); rc=$?
[ "$rc" = 2 ] && [ ! -s "$WORK/calls" ] || bad "run, a plan without a version: rc=$rc, $out"

# A release: archive and upload with the planned version, then the submission of that build.
plan release 1.0.26 "1.0.25 is live"
out=$(ci run "${SECRETS[@]:3}"); rc=$?
number=$(sed -n 's/^DOZO_IOS_BUILD_NUMBER=//p' "$WORK/env.archive")
[ "$rc" = 0 ] && [ "$(last "$out")" = "IOS-RELEASE: PASS ($TAG is 1.0.26 ($number), submitted for App Review and released when approved)" ] || bad "run: rc=$rc, $out"
[ "$(tr '\n' ' ' <"$WORK/calls")" = "archive upload " ] || bad "run: build.sh was called as: $(tr '\n' ' ' <"$WORK/calls")"
[[ $number =~ ^[0-9]{10}$ ]] && grep -qx "submit 1.0.26 $number" "$WORK/node.calls" || bad "run: the build submitted is not the build archived ($number): $(cat "$WORK/node.calls")"
for want in DOZO_IOS_VERSION=1.0.26 DOZO_MOBILE_STAGE_READY=1 "DOZO_IOS_KEYCHAIN=$CI/signing.keychain-db" "DOZO_ASC_KEY_P8=$CI/AuthKey.p8" \
  DOZO_ASC_KEY_ID=ABCDE12345 DOZO_APPLE_TEAM_ID=ABCDE12345; do
  grep -qx "$want" "$WORK/env.archive" || bad "run: build.sh archive did not get $want"
done
# The key reaches build.sh as a file's path, the certificate not at all, whatever the step's environment held.
! grep -qE 'MIGTAgEA|DOZO_IOS_DIST_CERT' "$WORK/env.archive" || bad "run: build.sh saw the key's text or the certificate"
grep -qx 'released=true' "$WORK/output" && grep -qx 'version=1.0.26' "$WORK/output" || bad "run: outputs are $(tr '\n' ' ' <"$WORK/output")"

# build.sh skips with exit 0 when a value is missing: that is not a pass, and nothing is uploaded.
plan release 1.0.26 "1.0.25 is live"
echo 'echo "[mobile] archive skipped: not set: DOZO_ASC_KEY_ID"' >"$WORK/build.archive"
out=$(ci run); rc=$?
[ "$rc" = 2 ] && [[ "$(last "$out")" == *"build.sh archive failed; nothing was uploaded)" ]] && [ "$(tr '\n' ' ' <"$WORK/calls")" = "archive " ] || bad "run, archive skipped: rc=$rc, $out"
# A failed archive shows the end of Xcode's log; a failed upload submits nothing.
plan release 1.0.26 "1.0.25 is live"
mkdir -p "$R/dozo/mobile/.build"
printf 'echo "error: no profile for the widget" >"%s/dozo/mobile/.build/archive.log"; exit 2\n' "$R" >"$WORK/build.archive"
out=$(ci run); rc=$?
[ "$rc" = 2 ] && grep -q 'error: no profile for the widget' <<<"$out" || bad "run, archive failed: rc=$rc, $out"
plan release 1.0.26 "1.0.25 is live"
echo 'echo "[mobile] archive PASS"' >"$WORK/build.archive"
echo 'exit 2' >"$WORK/build.upload"
out=$(ci run); rc=$?
[ "$rc" = 2 ] && [[ "$(last "$out")" == *"build.sh upload failed; nothing was submitted)" ]] && ! grep -q submit "$WORK/node.calls" || bad "run, upload failed: rc=$rc, $out"
# Uploaded but not submitted: a failure that says the next run starts over, and no release is recorded.
plan release 1.0.26 "1.0.25 is live"
echo 'echo "[mobile] upload PASS"' >"$WORK/build.upload"
echo 2 >"$WORK/submit.rc"
out=$(ci run); rc=$?
[ "$rc" = 2 ] && [[ "$(last "$out")" == *"uploaded to TestFlight but not submitted for review; the next run builds and submits again)" ]] || bad "run, submission failed: rc=$rc, $out"
! grep -q released "$WORK/output" || bad "run, submission failed: a release was recorded"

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
grep -qE "^    - cron: \"[0-9]+ [0-9]+ 1,15 \* \*\"$" <<<"$wf" || bad "workflow: the schedule is not the 1st and the 15th of a month"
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
[ "$(grep -c 'secrets\.' <<<"$wf")" = "$(grep -c 'secrets\.' <<<"$release")" ] || bad "workflow: a job other than the release job reads a secret"
grep -qx '          ref: ${{ needs.commit.outputs.sha }}' <<<"$release" || bad "workflow: the job with the secrets does not build the commit production runs"
grep -qx "    if: needs.commit.outputs.release == 'true'" <<<"$release" || bad "workflow: the release job does not wait for a commit to release"
# The first step names a missing secret; the last removes the key and the keychain however the job ends.
first=$(sed -n '/^    steps:$/,$p' <<<"$release" | sed -n '2p')
[ "$first" = "      - name: Require the release secrets" ] || bad "workflow: the release job's first step is not the check for missing secrets"
for name in DOZO_ASC_KEY_ID DOZO_ASC_ISSUER_ID DOZO_ASC_KEY_P8 DOZO_APPLE_TEAM_ID DOZO_IOS_DIST_CERT_P12 DOZO_IOS_DIST_CERT_PASSWORD; do
  [ "$(grep -c "^          $name: \${{ secrets.$name }}$" <<<"$release")" = 2 ] || bad "workflow: $name is not checked first and handed to setup, and to nothing else"
  grep -A2 '          for name in ' <<<"$release" | grep -qw "$name" || bad "workflow: the first step does not check $name"
done
grep -B3 'release-ci.sh cleanup' <<<"$release" | grep -qx '        if: always()' || bad "workflow: the key and the keychain are not removed when the job fails"
sed -n '/^  release:$/,/^    steps:$/p' <<<"$release" | grep -A1 '^    permissions:$' | grep -qx '      contents: read' || bad "workflow: the job with the secrets may do more than read the repository"
# The one job that may write (a tag) has no secret, no environment and runs nothing of the repository.
tag=$(sed -n '/^  tag:$/,$p' <<<"$wf")
grep -qx "    if: always() && needs.release.outputs.released == 'true'" <<<"$tag" || bad "workflow: a submitted release is not tagged when a later step of its job failed"
! grep -qE 'checkout|environment:|release-ci|build\.sh' <<<"$tag" || bad "workflow: the tag job checks out or runs the repository, or has an environment"
[ "$(grep -c 'contents: write' <<<"$wf")" = 1 ] && grep -q 'contents: write' <<<"$tag" || bad "workflow: a job other than the tag job may write to the repository"

[ "$FAILED" -eq 0 ] && echo "[ios.test] PASS"
exit "$FAILED"

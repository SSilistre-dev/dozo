#!/usr/bin/env bash
# The iOS release that .github/workflows/dozo-mobile-ios.yml runs with nobody at a Mac. Not a second
# build path: `run` calls build.sh archive and upload as a person would, then does what the person
# did by hand in App Store Connect (ios-release.mjs).
#   commit   On Ubuntu, with no Apple secret. Names the commit to release: the one the last
#            dozo-deploy run with a successful deploy job put on production (asked through `gh`,
#            which needs GH_TOKEN and GITHUB_REPOSITORY), so the app never runs ahead of the server.
#            It must be on main. When a tag ios-v* already holds it, or (a scheduled run) no
#            upstream sync merged since the newest ios-v* tag, there is nothing to do. Writes
#            sha= and release=true|false to $GITHUB_OUTPUT.
#   plan     On the macOS runner, with the App Store Connect key in its environment and no other
#            secret. Asks the App Store what is live. A version on its way to customers: nothing
#            to do. A rejected one, or one a review draft holds: fails, for a person. Otherwise
#            the live version with its last number raised by one (or a version already open
#            there) and a build number, written to $DOZO_CI_DIR (default $RUNNER_TEMP/dozo-ios)
#            for the steps after it, and build=true to $GITHUB_OUTPUT. The key is a file only
#            while this step runs. It runs nothing but this repository's own scripts.
#   prepare  build.sh prepare for that version: the dependencies, CocoaPods, the native project.
#            Everything of the build that runs other people's install scripts, and it runs
#            before setup, with no key and no keychain on the machine; it refuses to run after.
#   setup    Writes the App Store Connect key and the settings, each 0600, and a keychain of
#            this run's own with the distribution identity, into $DOZO_CI_DIR. Input is the
#            environment, under the names of dozo/mobile/README.md, Release; no value is
#            printed or kept in the repository.
#   run      build.sh archive and upload for the prepared build, and the submission for review,
#            released when approved. Once Apple accepted the submission the release is recorded
#            (released=true and version= to $GITHUB_OUTPUT), even when App Store Connect does
#            not show it waiting for review yet: that is a warning in the verdict. Needs no
#            secret in its environment.
#   cleanup  removes what plan, setup and run wrote, the keychain included.
# Last line of commit, plan (when it ends the run) and run:
# IOS-RELEASE: PASS|NOTHING TO DO|FAIL (...). Exit 0, 2 failure, 64 usage.
set -Eeuo pipefail
export LC_ALL=C

here=$(cd "$(dirname "$0")" && pwd)
repo=$(cd "$here/../.." && pwd)
dir=${DOZO_CI_DIR:-${RUNNER_TEMP:+$RUNNER_TEMP/dozo-ios}}
keychain=$dir/signing.keychain-db
actions=${GITHUB_ACTIONS:-}

say() { printf '[ios-release] %s\n' "$*"; }
die() {
  printf '[ios-release] FAIL: %s\n' "$*" >&2
  [ "$actions" != true ] || printf '::error title=dozo-mobile-ios::%s\n' "$*"
  exit 2
}
out() { [ -z "${GITHUB_OUTPUT:-}" ] || printf '%s\n' "$1" >>"$GITHUB_OUTPUT"; }

# verdict PASS|"NOTHING TO DO"|FAIL <text>: the last line, also in the run's summary; a failure is
# an annotation too. Ends the run: nothing may follow a verdict.
verdict() {
  local line="IOS-RELEASE: $1 ($2)"
  [ "$1" != FAIL ] || [ "$actions" != true ] || printf '::error title=dozo-mobile-ios::%s\n' "$line"
  [ -z "${GITHUB_STEP_SUMMARY:-}" ] || printf '%s\n' "$line" >>"$GITHUB_STEP_SUMMARY"
  echo "$line"
  [ "$1" = FAIL ] || exit 0
  exit 2
}

commit() {
  local slug=${GITHUB_REPOSITORY:-} runs id candidate deployed sha="" tag upstream
  [ -n "$slug" ] || die "GITHUB_REPOSITORY is not set"
  # Filtered here, not with the API's status=, which can leave a finished run out for hours.
  runs=$(gh api "repos/$slug/actions/workflows/dozo-deploy.yml/runs?branch=main&per_page=30" \
    --jq '.workflow_runs[] | select(.conclusion == "success") | "\(.id) \(.head_sha)"') || die "the dozo-deploy runs could not be listed"
  # Newest first. A run counts only when its deploy job itself succeeded: a run whose jobs were
  # all skipped (DOZO_AUTO_DEPLOY off) deployed nothing.
  while read -r id candidate; do
    [ -n "$id" ] || continue
    # A call that failed is not "this run deployed nothing": the loop would go on to an older
    # commit, one production no longer runs.
    deployed=$(gh api "repos/$slug/actions/runs/$id/jobs?per_page=100" \
      --jq '[.jobs[] | select(.name == "deploy to production" and .conclusion == "success")] | length') && [[ $deployed =~ ^[0-9]+$ ]] ||
      verdict FAIL "the jobs of dozo-deploy run $id could not be read, so the commit production runs is not known; nothing was built"
    if [ "$deployed" -ge 1 ]; then
      sha=$candidate
      break
    fi
  done <<<"$runs"
  [ -n "$sha" ] || verdict FAIL "no dozo-deploy run has deployed main, so the commit production runs is not known; nothing was built"
  [[ $sha =~ ^[0-9a-f]{40}$ ]] && git -C "$repo" cat-file -e "$sha^{commit}" 2>/dev/null ||
    die "the deployed commit is not in this checkout (it needs the whole history)"
  git -C "$repo" merge-base --is-ancestor "$sha" origin/main ||
    verdict FAIL "the deployed commit ${sha:0:12} is not on main; nothing was built"
  while read -r tag; do
    [ -n "$tag" ] || continue
    if git -C "$repo" merge-base --is-ancestor "$sha" "refs/tags/$tag"; then
      out release=false
      verdict "NOTHING TO DO" "production runs ${sha:0:12}, which $tag already released"
    fi
  done < <(git -C "$repo" tag --list 'ios-v*')
  # The schedule follows the monthly upstream sync (dozo/SYNC.md): no sync merged since the last
  # release, nothing to build. A person who starts the run asks regardless.
  tag=$(git -C "$repo" tag --list 'ios-v*' | grep -E '^ios-v[0-9]+\.[0-9]+\.[0-9]+$' | sort -V | tail -n 1 || true)
  if [ -n "$tag" ] && [ "${GITHUB_EVENT_NAME:-}" != workflow_dispatch ]; then
    upstream=$(git -C "$repo" merge-base "$sha" origin/upstream-main 2>/dev/null) ||
      verdict FAIL "${sha:0:12} and origin/upstream-main share no commit (the checkout needs upstream-main); nothing was built"
    if git -C "$repo" merge-base --is-ancestor "$upstream" "refs/tags/$tag"; then
      out release=false
      verdict "NOTHING TO DO" "no upstream sync merged between $tag and ${sha:0:12}, the commit production runs"
    fi
  fi
  git -C "$repo" cat-file -e "$sha:dozo/mobile/release-ci.sh" 2>/dev/null ||
    verdict FAIL "production runs ${sha:0:12}, from before the release scripts existed: deploy main first; nothing was built"
  out "sha=$sha"
  out release=true
  verdict PASS "the commit to release is ${sha:0:12}, the one production runs"
}

# The App Store Connect key from the environment as a file of this run's own (the .p8 file's text
# or its base64), after a look at the two ids that go with it.
write_key() {
  [[ ${DOZO_ASC_KEY_ID:-} =~ ^[A-Z0-9]{10}$ ]] || die "DOZO_ASC_KEY_ID is not a 10-character key id"
  [[ ${DOZO_ASC_ISSUER_ID:-} =~ ^[0-9a-fA-F-]{36}$ ]] || die "DOZO_ASC_ISSUER_ID is not an issuer id (a UUID)"
  umask 077
  mkdir -p "$dir"
  case ${DOZO_ASC_KEY_P8:-} in
    -----BEGIN*) printf '%s\n' "$DOZO_ASC_KEY_P8" | tr -d '\r' >"$dir/AuthKey.p8" ;;
    *) printf '%s' "${DOZO_ASC_KEY_P8:-}" | tr -d ' \r\n' | base64 --decode >"$dir/AuthKey.p8" 2>/dev/null || true ;;
  esac
  [ "$(head -c 27 "$dir/AuthKey.p8")" = "-----BEGIN PRIVATE KEY-----" ] || {
    rm -f "$dir/AuthKey.p8"
    die "DOZO_ASC_KEY_P8 is neither a .p8 file's text nor its base64"
  }
}

plan() {
  local sha plan action version detail number
  write_key
  # However this step ends: the steps after it install other people's code.
  trap 'rm -f "$dir/AuthKey.p8"' EXIT
  sha=$(git -C "$repo" rev-parse --short=12 HEAD)
  plan=$(DOZO_ASC_KEY_P8="$dir/AuthKey.p8" node "$here/ios-release.mjs" plan) ||
    verdict FAIL "$sha: App Store Connect did not say what is live; nothing was built"
  action=$(sed -n 's/^action=//p' <<<"$plan")
  version=$(sed -n 's/^version=//p' <<<"$plan")
  detail=$(sed -n 's/^detail=//p' <<<"$plan")
  case $action in
    wait)
      out build=false
      verdict "NOTHING TO DO" "$detail on the App Store; a second version is not stacked on it"
      ;;
    blocked) verdict FAIL "$detail on the App Store: a person has to act in App Store Connect; nothing was built" ;;
    release) [[ $version =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]] || verdict FAIL "$sha: the plan names no version; nothing was built" ;;
    *) verdict FAIL "$sha: the plan could not be read; nothing was built" ;;
  esac
  number=$(date -u +%y%m%d%H%M)
  printf 'VERSION=%s\nNUMBER=%s\n' "$version" "$number" >"$dir/plan.conf"
  out build=true
  say "$detail: releasing $sha as $version ($number)"
}

# The version and build number plan chose, for this run's build.
planned() {
  [ -r "$dir/plan.conf" ] || die "no plan at $dir/plan.conf: run plan first"
  # shellcheck source=/dev/null
  . "$dir/plan.conf"
  export DOZO_IOS_VERSION=$VERSION DOZO_IOS_BUILD_NUMBER=$NUMBER DOZO_MOBILE_STAGE_READY=1
}

prepare() {
  local sha
  # The point of this step is that nothing worth stealing exists while it runs.
  [ ! -e "$dir/AuthKey.p8" ] && [ ! -e "$keychain" ] ||
    die "the key or the keychain is on this machine already: prepare runs before setup"
  unset DOZO_ASC_KEY_ID DOZO_ASC_ISSUER_ID DOZO_ASC_KEY_P8 DOZO_APPLE_TEAM_ID DOZO_IOS_DIST_CERT_P12 DOZO_IOS_DIST_CERT_PASSWORD
  planned
  sha=$(git -C "$repo" rev-parse --short=12 HEAD)
  build prepare || verdict FAIL "$sha as $VERSION ($NUMBER): build.sh prepare failed (the dependencies, the native project); nothing was signed or uploaded"
}

setup() {
  local name pass v
  [[ ${DOZO_APPLE_TEAM_ID:-} =~ ^[A-Z0-9]{10}$ ]] || die "DOZO_APPLE_TEAM_ID is not a 10-character team id"
  write_key
  printf '%s' "${DOZO_IOS_DIST_CERT_P12:-}" | tr -d ' \r\n' | base64 --decode >"$dir/cert.p12" 2>/dev/null && [ -s "$dir/cert.p12" ] || {
    rm -f "$dir/cert.p12"
    die "DOZO_IOS_DIST_CERT_P12 is not the base64 of a .p12 file"
  }
  # A keychain of this run's own with a password nobody keeps: the runner's login keychain is not touched.
  pass=$(openssl rand -hex 24)
  security create-keychain -p "$pass" "$keychain"
  security set-keychain-settings -lut 21600 "$keychain"
  security unlock-keychain -p "$pass" "$keychain"
  # -x: the private key can sign in this job and cannot be read back out of the keychain.
  security import "$dir/cert.p12" -k "$keychain" -f pkcs12 -x -P "${DOZO_IOS_DIST_CERT_PASSWORD:-}" \
    -T /usr/bin/codesign -T /usr/bin/security >/dev/null 2>&1 || {
    rm -f "$dir/cert.p12"
    die "DOZO_IOS_DIST_CERT_PASSWORD does not open the .p12 in DOZO_IOS_DIST_CERT_P12"
  }
  rm -f "$dir/cert.p12"
  # Without this codesign waits for a person to allow the key in a dialog.
  security set-key-partition-list -S apple-tool:,apple:,codesign: -s -k "$pass" "$keychain" >/dev/null 2>&1 ||
    die "the key in the keychain could not be opened to codesign"
  # Valid means not expired and issued by Apple: an expired certificate stops here, before any build.
  name=$(security find-identity -v -p codesigning "$keychain" | sed -n 's/.*"\(.* Distribution: .*\)"$/\1/p' | head -n 1)
  [ -n "$name" ] || die "DOZO_IOS_DIST_CERT_P12 holds no valid distribution identity (the Apple Distribution certificate with its private key; an expired one is not valid): export the current one"
  # build.sh reads the serial of the keychain's distribution certificate: there must be one to read.
  [ "$(security find-certificate -a -c Distribution "$keychain" | grep -c '"alis"')" = 1 ] ||
    die "DOZO_IOS_DIST_CERT_P12 holds more than one distribution certificate: export only the current one"
  if [ "$actions" = true ]; then
    # The identity carries the account holder's name, and Xcode prints it.
    name=${name#*: }
    printf '::add-mask::%s\n' "$name" "${name% (*}"
  fi
  for v in DOZO_ASC_KEY_ID DOZO_ASC_ISSUER_ID DOZO_APPLE_TEAM_ID; do printf '%s=%q\n' "$v" "${!v}"; done >"$dir/release.conf"
  say "key, settings and a keychain with the distribution identity written"
}

# build <step>: build.sh, which exits 0 when it skips for a missing value: only its PASS line counts.
build() {
  local log=$dir/build.log rc=0 last
  "$here/build.sh" "$1" 2>&1 | tee "$log" || rc=$?
  if [ "$rc" -ne 0 ] || ! grep -qxF "[mobile] $1 PASS" "$log"; then
    # Xcode's own log says why; a secret in it is masked by the runner.
    last=$(find "$here/.build" -maxdepth 1 -name '*.log' -newer "$dir/plan.conf" -exec ls -t {} + 2>/dev/null | head -n 1)
    [ -z "$last" ] || { say "the end of $last:"; tail -n 80 "$last"; }
    return 1
  fi
}

run() {
  local conf=$dir/release.conf sha version number rc=0
  [ -r "$conf" ] || die "no settings at $conf: run setup first"
  # shellcheck source=/dev/null
  . "$conf"
  export DOZO_ASC_KEY_ID DOZO_ASC_ISSUER_ID DOZO_APPLE_TEAM_ID DOZO_ASC_KEY_P8="$dir/AuthKey.p8"
  # The build gets the key as a file and the certificate in the keychain, never as text.
  unset DOZO_IOS_DIST_CERT_P12 DOZO_IOS_DIST_CERT_PASSWORD
  planned
  version=$VERSION number=$NUMBER
  export DOZO_IOS_PREPARED=1 DOZO_IOS_KEYCHAIN=$keychain
  sha=$(git -C "$repo" rev-parse --short=12 HEAD)

  build archive || verdict FAIL "$sha as $version ($number): build.sh archive failed; nothing was uploaded"
  build upload || verdict FAIL "$sha as $version ($number): build.sh upload failed; nothing was submitted"
  node "$here/ios-release.mjs" submit "$version" "$number" || rc=$?
  # 3: Apple accepted the submission, and App Store Connect did not show the version waiting for
  # review in time. The release went out, so it is recorded: a run that called this a failure
  # would leave no tag, and the next one would release the same commit again as the next version.
  [ "$rc" -eq 0 ] || [ "$rc" -eq 3 ] ||
    verdict FAIL "$sha as $version ($number): uploaded to TestFlight but not submitted for review; the next run builds and submits again"
  out released=true
  out "version=$version"
  [ "$rc" -eq 0 ] || {
    [ "$actions" != true ] || printf '::warning title=dozo-mobile-ios::%s\n' "$version was submitted, but App Store Connect did not show it waiting for review within two minutes: look there"
    verdict PASS "$sha is $version ($number), submitted for App Review; WARNING: App Store Connect did not show it waiting for review within two minutes, look there"
  }
  verdict PASS "$sha is $version ($number), submitted for App Review and released when approved"
}

cleanup() {
  local f
  [ ! -f "$keychain" ] || security delete-keychain "$keychain" 2>/dev/null || rm -f "$keychain"
  # build.sh removes these itself when it ends; a job that was stopped leaves them.
  if [ -f "$here/.build/profiles/installed" ]; then
    while IFS= read -r f; do rm -f "$f"; done <"$here/.build/profiles/installed"
  fi
  rm -rf "$here"/.build/asc.* "$here/.build/profiles"
  # By name, never the folder whole: DOZO_CI_DIR may be a folder that holds other things.
  rm -f "$dir/AuthKey.p8" "$dir/cert.p12" "$dir/release.conf" "$dir/plan.conf" "$dir/build.log"
  rmdir "$dir" 2>/dev/null || true
}

# shellcheck disable=SC2015 # usage is printed when the count or the action is wrong, as intended
[ $# -eq 1 ] && case $1 in commit | plan | prepare | setup | run | cleanup) true ;; *) false ;; esac || {
  echo "usage: release-ci.sh commit | plan | prepare | setup | run | cleanup" >&2
  exit 64
}
[ "$1" = commit ] || [ -n "$dir" ] || die "set DOZO_CI_DIR (a runner sets RUNNER_TEMP)"
"$1"

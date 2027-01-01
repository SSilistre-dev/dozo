#!/usr/bin/env bash
# The desktop release with nobody at a keyboard (dozo/desktop/README.md, "Updates"). The first two
# actions are the scheduled workflow's (.github/workflows/dozo-desktop-auto-release.yml), the other
# four the release workflow's (dozo-desktop-release.yml), which runs on a desktop-v<version> tag.
#   plan     Is there anything to release, and under which versions? Reads the last successful
#            dozo-deploy run, the published releases (gh) and the tags of this checkout. Writes
#            sha, desktop, server, server_new and release=yes to $GITHUB_OUTPUT. A scheduled run
#            also needs an upstream sync merged since the last published release.
#            Last line: DESKTOP-AUTO: PLAN|SKIP|FAIL (...).
#   run      Tags $SHA and starts the workflows on the tags, one after the other: the local server
#            (only when SERVER_NEW=yes; its release is then published, never as the latest), then
#            the desktop app. Waits for each. A run that failed only because no runner took a
#            job (the job ended without a step) has its failed jobs run again, at most 3 times; a
#            job in which a step ran is never run again. Last line: DESKTOP-AUTO: PASS|FAIL (...).
#   tag <ref name>
#            The run's ref is desktop-v<x.y.z>, not older than the version in the tree, and the
#            local server the app will be built for (SERVER, or the tree's) is the newest published
#            one, with a manifest that can be downloaded.
#   stamp <version> [<server version>]
#            Writes the version into tauri.conf.json, Cargo.toml and Cargo.lock, and the local
#            server's into src/stack.rs: the lines a release commit used to change, changed in the
#            build's own checkout. A file laid out differently fails.
#   publish <tag> <dir>
#            Makes the draft the latest release, only when the Mac app is notarized (NOTARIZED=yes),
#            every file is on the draft and <dir>/latest.json names the version.
#   verdict  One line from the release workflow's job results (VERSION_RESULT, MACOS_RESULT,
#            WINDOWS_RESULT, LINUX_RESULT, RELEASE_RESULT): DESKTOP-RELEASE: PASS|FAIL (...). It
#            tells a build that failed from a job no runner took (GITHUB_RUN_ID, GITHUB_RUN_ATTEMPT).
# Needs git and gh; no value it handles is secret. Exit 0 ok, 2 failed, 64 usage.
set -Eeuo pipefail
export LC_ALL=C

here=$(cd "$(dirname "$0")" && pwd)
repo=$(cd "$here/../.." && pwd)
actions=${GITHUB_ACTIONS:-}
R=${GITHUB_REPOSITORY:-}
poll=${DOZO_RELEASE_POLL:-30}
SEMVER='^[0-9]+\.[0-9]+\.[0-9]+$'
SERVER_RE='^[0-9]+\.[0-9]+\.[0-9]+-[0-9]+$'
# How often a run whose jobs no runner took is started again (about a quarter of an hour each:
# that is how long GitHub looks for a runner before it gives the job up).
RETRIES=3

# The app embeds the sandbox's purchase check at build time.
DESKTOP_PATHS=(dozo/desktop infra/sandboxes/computer/rakazo-page-browser
  ':!dozo/desktop/README.md' ':!dozo/desktop/tests' ':!dozo/desktop/release-ci.test.sh')
# What a server bundle is built from: the server side of the branded tree and what brands it
# (dozo/server-bundle/README.md). apps/desktop/package.json carries upstream's version.
SERVER_PATHS=(apps/api apps/worker apps/web apps/desktop/package.json packages patches package.json
  pnpm-lock.yaml pnpm-workspace.yaml scripts/build-server.mjs scripts/build-server-bundle.mjs
  dozo/brand dozo/deps dozo/theme dozo/server-bundle dozo/relay)
# Every file of a desktop release, under its fixed name (latest-json.sh, the landing page's links).
ASSETS=(Dozo-macOS.dmg Dozo-macOS.app.tar.gz Dozo-macOS.app.tar.gz.sig
  Dozo-Windows-x64-setup.exe Dozo-Windows-x64-setup.exe.sig
  Dozo-Linux-x86_64.AppImage Dozo-Linux-x86_64.AppImage.sig
  Dozo-Linux-amd64.deb Dozo-Linux-amd64.deb.sig latest.json SHA256SUMS.txt)

say() { printf '[release-ci] %s\n' "$*"; }
die() {
  printf '[release-ci] FAIL: %s\n' "$*" >&2
  [ "$actions" != true ] || printf '::error title=desktop release::%s\n' "$*"
  exit 2
}
# verdict <name> PASS|PLAN|SKIP|FAIL <text>: the last line, also in the run's summary; a failure is
# an annotation too. Ends the run: nothing may follow a verdict.
verdict() {
  local line="$1: $2 ($3)"
  [ "$2" != FAIL ] || [ "$actions" != true ] || printf '::error title=%s::%s\n' "$1" "$line"
  [ -z "${GITHUB_STEP_SUMMARY:-}" ] || printf '%s\n' "$line" >>"$GITHUB_STEP_SUMMARY"
  echo "$line"
  [ "$2" != FAIL ] || exit 2
  exit 0
}
newest() { sort -V | tail -n 1; }
# version_at <commit> <file>: the first two-space-indented "version" of a JSON file at a commit.
version_at() { git -C "$repo" show "$1:$2" 2>/dev/null | sed -n 's/^  "version": "\([^"]*\)".*/\1/p' | head -n 1 || true; }
# changed <from> <to> <path...>: true when a path differs between the two commits. A comparison
# git cannot make ends the run: it is never read as "changed".
changed() {
  local rc=0
  git -C "$repo" diff --quiet "$1" "$2" -- "${@:3}" || rc=$?
  [ "$rc" -le 1 ] || verdict DESKTOP-AUTO FAIL "git could not compare $1 and $2"
  [ "$rc" -eq 1 ]
}
# synced_since <tag> <commit>: true when <commit> holds an upstream commit <tag> does not, that is
# an upstream sync merged in between. No origin/upstream-main ends the run: never read as "no sync".
synced_since() {
  local up
  up=$(git -C "$repo" merge-base "$2" origin/upstream-main 2>/dev/null) ||
    verdict DESKTOP-AUTO FAIL "${2:0:12} and origin/upstream-main share no commit (the checkout needs upstream-main)"
  ! git -C "$repo" merge-base --is-ancestor "$up" "$1"
}
# Published, not merely tagged: a release whose build failed reached nobody.
published() {
  gh api "repos/$R/releases?per_page=100" --paginate --jq '.[] | select(.draft | not) | .tag_name'
}
# newest_server: of the tags on stdin, the server-v<x.y.z>-<n> with the highest revision.
newest_server() { grep -E '^server-v[0-9]+\.[0-9]+\.[0-9]+-[0-9]+$' | sort -t- -k3,3n | tail -n 1 || true; }

plan() {
  local sha tags base server_tag latest floor desktop server server_new=no revision upstream
  [ -n "$R" ] || verdict DESKTOP-AUTO FAIL "GITHUB_REPOSITORY is not set"
  # The commit production runs, which passed the full gate (make qa) there: never main's own tip.
  # Filtered here, not with the API's status=, which can leave a finished run out for hours.
  sha=$(gh api "repos/$R/actions/workflows/dozo-deploy.yml/runs?branch=main&per_page=30" \
    --jq '[.workflow_runs[] | select(.conclusion == "success")][0].head_sha // empty') || verdict DESKTOP-AUTO FAIL "the dozo-deploy runs could not be read"
  [ -n "$sha" ] || verdict DESKTOP-AUTO FAIL "no successful dozo-deploy run on main: there is no gated commit to release"
  git -C "$repo" merge-base --is-ancestor "$sha" origin/main 2>/dev/null ||
    verdict DESKTOP-AUTO FAIL "$sha, the last deployed commit, is not on main"

  # A release that was never published is not a base to compare with.
  tags=$(published) || verdict DESKTOP-AUTO FAIL "the releases could not be read"
  base=$(grep -E '^desktop-v[0-9]+\.[0-9]+\.[0-9]+$' <<<"$tags" | newest || true)
  server_tag=$(newest_server <<<"$tags")
  [ -n "$base" ] && [ -n "$server_tag" ] ||
    verdict DESKTOP-AUTO FAIL "no published desktop-v<x.y.z> or server-v<x.y.z>-<n> release to follow: the first of each is made by hand"
  git -C "$repo" rev-parse -q --verify "refs/tags/$base^{commit}" >/dev/null &&
    git -C "$repo" rev-parse -q --verify "refs/tags/$server_tag^{commit}" >/dev/null ||
    verdict DESKTOP-AUTO FAIL "tag $base or $server_tag is not in this checkout (it needs the whole history and the tags)"

  git -C "$repo" merge-base --is-ancestor "$base" "$sha" ||
    verdict DESKTOP-AUTO SKIP "production runs ${sha:0:12}, which does not contain $base"
  # The release workflow that runs is the tagged commit's own copy.
  git -C "$repo" cat-file -e "$sha:dozo/desktop/release-ci.sh" 2>/dev/null ||
    verdict DESKTOP-AUTO SKIP "production runs ${sha:0:12}, from before this release path: it starts with the first deploy that has it"
  changed "$base" "$sha" "${DESKTOP_PATHS[@]}" "${SERVER_PATHS[@]}" ||
    verdict DESKTOP-AUTO SKIP "nothing the app or its local server is built from changed between $base and ${sha:0:12}"
  # The schedule follows the monthly upstream sync (dozo/SYNC.md): no sync merged since $base, no
  # release. A person who starts the run asks regardless.
  if [ "${GITHUB_EVENT_NAME:-}" != workflow_dispatch ] && ! synced_since "$base" "$sha"; then
    verdict DESKTOP-AUTO SKIP "no upstream sync merged between $base and ${sha:0:12}"
  fi

  # The next patch after the newest tag, published or not (a number is never used twice), or the
  # tree's own version when a person raised it past that.
  latest=$(git -C "$repo" tag -l 'desktop-v*' | grep -E '^desktop-v[0-9]+\.[0-9]+\.[0-9]+$' | newest)
  latest=${latest#desktop-v}
  floor=$(version_at "$sha" dozo/desktop/tauri.conf.json)
  desktop=$(printf '%s\n' "${latest%.*}.$((${latest##*.} + 1))" "$floor" | newest)

  # The published server stays unless production moved what it is built from past it. One a person
  # released from a commit production does not run yet is kept as well.
  if git -C "$repo" merge-base --is-ancestor "$server_tag" "$sha" && changed "$server_tag" "$sha" "${SERVER_PATHS[@]}"; then
    revision=$(git -C "$repo" tag -l 'server-v*' | sed -n 's/^server-v[0-9.]*-\([0-9][0-9]*\)$/\1/p' | sort -n | tail -n 1)
    upstream=$(version_at "$sha" apps/desktop/package.json)
    [[ $upstream =~ $SEMVER ]] || verdict DESKTOP-AUTO FAIL "apps/desktop/package.json at ${sha:0:12} names no version"
    server="$upstream-$((revision + 1))" server_new=yes
  else
    server=${server_tag#server-v}
  fi

  printf '%s\n' "sha=$sha" "desktop=$desktop" "server=$server" "server_new=$server_new" release=yes >>"${GITHUB_OUTPUT:-/dev/null}"
  verdict DESKTOP-AUTO PLAN "desktop $desktop with local server $server ($([ "$server_new" = yes ] && echo new || echo as published)) from ${sha:0:12}"
}

# not_run <run id> <attempt>: of that attempt's jobs that did not pass, "<steps run>\t<name>" each.
# No step means no runner took the job: nothing of it ran, so running it again repeats nothing.
# Left out: jobs skipped for another's failure, and Verdict, which only reports the others.
not_run() {
  gh api "repos/$R/actions/runs/$1/attempts/$2/jobs?per_page=100" --paginate \
    --jq '.jobs[] | "\(.steps | length)\t\(.conclusion)\t\(.name)"' |
    awk -F'\t' '$2 != "success" && $2 != "skipped" && $3 != "Verdict" { print $1 "\t" $3 }'
}

# run_state <run id>: "<status> <attempt> <conclusion>", the conclusion empty until it has ended.
run_state() {
  gh run view "$1" --repo "$R" --json status,attempt,conclusion --jq '"\(.status) \(.attempt) \(.conclusion)"'
}

# start <workflow> <tag> [input...]: the tag on $SHA, a run of the workflow on that tag, and its
# end. Fails with the reason in $why unless the run succeeded.
why=""
start() {
  local workflow=$1 tag=$2 id="" tries=0 state url attempt jobs idle
  shift 2
  # Made with the job's own token, a tag starts no workflow by itself, so nothing runs twice.
  gh api "repos/$R/git/refs" --silent -f "ref=refs/tags/$tag" -f "sha=$SHA" ||
    { why="tag $tag could not be made on ${SHA:0:12}"; return 1; }
  gh workflow run "$workflow" --repo "$R" --ref "$tag" "$@" >/dev/null ||
    { why="$workflow could not be started on $tag"; return 1; }
  until id=$(gh run list --repo "$R" --workflow "$workflow" --branch "$tag" --event workflow_dispatch \
    --limit 1 --json databaseId --jq '.[0].databaseId // empty') && [ -n "$id" ]; do
    tries=$((tries + 1))
    [ "$tries" -lt 20 ] || { why="the run of $workflow on $tag did not appear"; return 1; }
    sleep "$poll"
  done
  url="https://github.com/$R/actions/runs/$id"
  say "$workflow on $tag: $url"
  while :; do
    # No limit of its own: the job's timeout is the limit. A question that fails is asked again.
    until state=$(run_state "$id") && [ "${state%% *}" = completed ]; do sleep "$poll"; done
    [ "${state##* }" != success ] || return 0
    attempt=${state#completed } attempt=${attempt%% *}
    why="$url ended ${state##* }"
    # A run a person cancelled also leaves jobs without a step, and stays stopped: a job no runner
    # took fails its run, it does not cancel it.
    [ "${state##* }" = failure ] || return 1
    # Again only when every job that did not pass ran no step: a build that failed on its merits
    # fails again, and a notarization that was sent must not be sent a second time unseen.
    jobs=$(not_run "$id" "$attempt") && [ -n "$jobs" ] && ! grep -qv "^0$(printf '\t')" <<<"$jobs" || return 1
    idle=$(cut -f2 <<<"$jobs" | tr '\n' ',' | sed 's/,$//; s/,/, /g')
    why="$url: no runner took $idle in $attempt attempts"
    [ "$attempt" -le "$RETRIES" ] || return 1
    say "no runner took $idle (no step ran): running the failed jobs again, attempt $((attempt + 1)) of $((RETRIES + 1))"
    # Asked until the run's attempt moves: one refusal (GitHub busy) must not end the release, a
    # person may have started it again meanwhile, and a run that is running refuses a second start.
    tries=0
    until gh run rerun "$id" --repo "$R" --failed >/dev/null 2>&1 || true
      state=$(run_state "$id") && [ "$(cut -d' ' -f2 <<<"$state")" -gt "$attempt" ]; do
      tries=$((tries + 1))
      [ "$tries" -lt 20 ] || { why="$url: no runner took $idle, and the run could not be started again"; return 1; }
      sleep "$poll"
    done
  done
}

run() {
  local commit='^[0-9a-f]{40}$'
  [[ ${SHA:-} =~ $commit && ${DESKTOP:-} =~ $SEMVER && ${SERVER:-} =~ $SERVER_RE ]] ||
    verdict DESKTOP-AUTO FAIL "SHA, DESKTOP and SERVER must be the plan's commit and versions"
  [ -n "$R" ] || verdict DESKTOP-AUTO FAIL "GITHUB_REPOSITORY is not set"
  if [ "${SERVER_NEW:-no}" = yes ]; then
    # First, and published before the app is built: the app's release starts by checking that
    # its server is the newest published one.
    start dozo-server-bundle.yml "server-v$SERVER" ||
      verdict DESKTOP-AUTO FAIL "local server $SERVER: $why; no desktop release was started"
    # Never the latest release: the apps read their own updates from that one.
    gh release edit "server-v$SERVER" --repo "$R" --draft=false --latest=false >/dev/null ||
      verdict DESKTOP-AUTO FAIL "local server $SERVER was built, but its release could not be published; no desktop release was started"
  fi
  start dozo-desktop-release.yml "desktop-v$DESKTOP" -f "server=$SERVER" ||
    verdict DESKTOP-AUTO FAIL "desktop $DESKTOP: $why; the latest release is unchanged"
  verdict DESKTOP-AUTO PASS "desktop $DESKTOP with local server $SERVER, from ${SHA:0:12}, is the latest release"
}

check_tag() {
  local version=${1#desktop-v} conf crate server tags want manifest
  [[ $1 == desktop-v* && $version =~ $SEMVER ]] ||
    die "$1 is not a desktop-v<x.y.z> tag: a release runs on its tag"
  conf=$(sed -n 's/^  "version": "\([^"]*\)".*/\1/p' "$here/tauri.conf.json" | head -n 1)
  crate=$(sed -n 's/^version = "\(.*\)"$/\1/p' "$here/Cargo.toml" | head -n 1)
  [[ $conf =~ $SEMVER ]] && [ "$conf" = "$crate" ] ||
    die "tauri.conf.json $conf, Cargo.toml $crate: they must match"
  [ "$(printf '%s\n' "$conf" "$version" | newest)" = "$version" ] ||
    die "tag $version is older than the tree's $conf: tag that version or a later one"
  # Before an hour of builds. A tag pushed by hand builds the tree's server, which the scheduled
  # releases leave behind: without this it would ship an older server to every new install.
  [ -n "$R" ] || die "GITHUB_REPOSITORY is not set"
  server=${SERVER:-$(sed -n 's/^const SERVER_VERSION: &str = "\(.*\)";$/\1/p' "$here/src/stack.rs")}
  [[ $server =~ $SERVER_RE ]] || die "'$server' is not a server version like 1.2.3-4"
  tags=$(published) || die "the releases could not be read"
  want=$(newest_server <<<"$tags")
  [ "server-v$server" = "$want" ] ||
    die "the app would be built for local server $server, but the newest published one is ${want#server-v}: raise SERVER_VERSION and the manifest's address in src/stack.rs, or start dozo-desktop-auto-release, which names it"
  # An app whose server cannot be downloaded cannot set up the server on this computer.
  manifest=$(curl -fsSL --retry 3 "https://github.com/$R/releases/download/server-v$server/manifest.json") &&
    grep -q "\"version\": *\"$server\"" <<<"$manifest" ||
    die "local server $server has no manifest to download that names it"
  say "releasing $version (the tree has $conf) with local server $server"
}

# line <file> <start of the line> <new line> [<the line before it>]: the one line that starts so
# (and follows that line) becomes <new line>. None or several: the file is not as expected.
line() {
  local tmp="$1.stamp"
  awk -v start="$2" -v new="$3" -v before="${4:-}" '
    index($0, start) == 1 && (before == "" || prev == before) { prev = $0; print new; n++; next }
    { prev = $0; print }
    END { exit n != 1 }' "$1" >"$tmp" && mv "$tmp" "$1" || {
    rm -f "$tmp"
    die "$1: expected one line starting '$2'${4:+ after '$4'}"
  }
}

stamp() {
  local version=$1 server=${2:-} tmp="$here/src/stack.rs.stamp"
  [[ $version =~ $SEMVER ]] || die "$version is not a version like 1.2.3"
  [ -z "$server" ] || [[ $server =~ $SERVER_RE ]] || die "$server is not a server version like 1.2.3-4"
  line "$here/tauri.conf.json" '  "version": "' "  \"version\": \"$version\","
  line "$here/Cargo.toml" 'version = "' "version = \"$version\"" 'name = "dozo-desktop"'
  line "$here/Cargo.lock" 'version = "' "version = \"$version\"" 'name = "dozo-desktop"'
  [ -n "$server" ] || { say "version $version; the local server stays as the tree has it"; return 0; }
  line "$here/src/stack.rs" 'const SERVER_VERSION: &str = "' "const SERVER_VERSION: &str = \"$server\";"
  # The manifest's address: only the tag between the two fixed parts changes.
  awk -v server="$server" '
    (i = index($0, "/releases/download/server-v")) && (j = index($0, "/manifest.json\"")) > i {
      $0 = substr($0, 1, i + 26) server substr($0, j); n++
    }
    { print }
    END { exit n != 1 }' "$here/src/stack.rs" >"$tmp" && mv "$tmp" "$here/src/stack.rs" || {
    rm -f "$tmp"
    die "src/stack.rs: expected one manifest address under /releases/download/server-v"
  }
  say "version $version with local server $server"
}

publish() {
  local tag=$1 dir=$2 version=${1#desktop-v} have file missing=""
  [ -n "$R" ] || die "GITHUB_REPOSITORY is not set"
  [ "${NOTARIZED:-}" = yes ] || die "macOS: the app is not notarized, so $tag stays a draft"
  have=$(gh release view "$tag" --repo "$R" --json assets --jq '.assets[] | select(.size > 0) | .name') ||
    die "the draft of $tag could not be read"
  for file in "${ASSETS[@]}"; do grep -qxF "$file" <<<"$have" || missing+=" $file"; done
  [ -z "$missing" ] || die "the draft of $tag lacks$missing, so it stays a draft"
  grep -q "\"version\": *\"$version\"" "$dir/latest.json" 2>/dev/null ||
    die "$dir/latest.json does not name version $version, so $tag stays a draft"
  gh release edit "$tag" --repo "$R" --draft=false --latest >/dev/null || die "$tag could not be published"
  say "$tag is published as the latest release"
}

conclude() {
  local tag=${GITHUB_REF_NAME:-the tag} name result failed="" idle="" jobs
  # Unknown (the question failed) reads as a failed build: the safe side, nothing is run again.
  jobs=$(not_run "${GITHUB_RUN_ID:-}" "${GITHUB_RUN_ATTEMPT:-}" 2>/dev/null) || jobs=""
  [ "${VERSION_RESULT:-}" = success ] ||
    verdict DESKTOP-RELEASE FAIL "$tag: the tag check failed, so nothing was built or published"
  for name in macOS Windows Linux; do
    result=$(printf '%s_RESULT' "$name" | tr '[:lower:]' '[:upper:]')
    [ "${!result:-}" != success ] || continue
    if grep -qxF "0$(printf '\t')$name" <<<"$jobs"; then idle+="${idle:+, }$name"; else failed+="${failed:+, }$name"; fi
  done
  [ -z "$failed" ] || verdict DESKTOP-RELEASE FAIL "$tag: the $failed build failed, so nothing was published"
  [ -z "$idle" ] ||
    verdict DESKTOP-RELEASE FAIL "$tag: no runner took the $idle job and no step of it ran, so nothing was published; \"Re-run failed jobs\" runs it without repeating anything (the scheduled release does that by itself)"
  [ "${RELEASE_RESULT:-}" = success ] ||
    verdict DESKTOP-RELEASE FAIL "$tag: all three built, but the release was not published (the Release job says why); a draft stays a draft"
  verdict DESKTOP-RELEASE PASS "$tag is the latest release"
}

case "${1:-} $#" in
  "plan 1") plan ;;
  "run 1") run ;;
  "tag 2") check_tag "$2" ;;
  "stamp 2" | "stamp 3") stamp "$2" "${3:-}" ;;
  "publish 3") publish "$2" "$3" ;;
  "verdict 1") conclude ;;
  *)
    echo "usage: release-ci.sh plan | run | tag <ref name> | stamp <version> [<server version>] | publish <tag> <dir> | verdict" >&2
    exit 64
    ;;
esac

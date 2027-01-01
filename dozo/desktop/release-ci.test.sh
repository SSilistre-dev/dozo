#!/usr/bin/env bash
# Offline checks of the unattended desktop release (release-ci.sh and the two workflows that run
# it). release-ci.sh runs from a scratch repository beside copies of the files it stamps, with a
# stub gh as GitHub and a stub curl as the published server manifest; no network, no tag, no
# release. Run by `gate.sh olc`.
# Usage: release-ci.test.sh. Exit 0 all pass, 1 a case failed (each is printed).
set -uo pipefail

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ROOT="$(cd "$HERE/../.." && pwd)"
AUTO="$ROOT/.github/workflows/dozo-desktop-auto-release.yml"
RELEASE="$ROOT/.github/workflows/dozo-desktop-release.yml"
WORK=$(mktemp -d "${TMPDIR:-/tmp}/dozo-release-test.XXXXXX")
FAILED=0
bad() { FAILED=1; echo "[release.test] FAIL: $*"; }
trap 'rm -rf "$WORK"' EXIT

R="$WORK/repo" D="$WORK/repo/dozo/desktop"
mkdir -p "$D/src" "$D/tests" "$R/apps/desktop" "$R/apps/api" "$WORK/bin"
cp "$HERE/tauri.conf.json" "$HERE/Cargo.toml" "$HERE/Cargo.lock" "$D/"
cp "$HERE/src/stack.rs" "$D/src/"
S="$D/release-ci.sh"
g() { git -C "$R" -c user.name=test -c user.email=test@example.invalid "$@"; }
# commit <message> <path...>: one commit of those paths; prints its id.
commit() {
  local message=$1
  shift
  g add -- "$@" && g commit -q -m "$message" && g rev-parse HEAD
}
# The tree's own version, whatever it is today, and the two patches after it.
TREE=$(sed -n 's/^  "version": "\([^"]*\)".*/\1/p' "$HERE/tauri.conf.json" | head -n 1)
NEXT="${TREE%.*}.$((${TREE##*.} + 1))"
NEXT2="${TREE%.*}.$((${TREE##*.} + 2))"
NEXT3="${TREE%.*}.$((${TREE##*.} + 3))"

# GitHub's stand-in: records each call, answers from files in $WORK.
cat >"$WORK/bin/gh" <<STUB
#!/usr/bin/env bash
echo "\$*" >>"$WORK/calls"
case "\$1 \$2" in
  # The jobs of one attempt of a run: "<steps>\t<conclusion>\t<name>" lines, as the query asks.
  "api repos/o/r/actions/runs/"*) f=\${2%/jobs*}; cat "$WORK/jobs.\${f##*/}" ;;
  "api repos/o/r/actions/"*) cat "$WORK/deployed" ;;
  "api repos/o/r/releases"*) cat "$WORK/published" ;;
  "api repos/o/r/git/refs") [ ! -e "$WORK/no-tag" ] ;;
  "workflow run") ;;
  "run list") case "\$*" in *dozo-server-bundle.yml*) echo 1 ;; *) echo 2 ;; esac ;;
  "run view")
    # One line per question; the last one stays.
    f="$WORK/state.\$3"
    head -n 1 "\$f"
    [ "\$(wc -l <"\$f")" -le 1 ] || { tail -n +2 "\$f" >"\$f.next" && mv "\$f.next" "\$f"; }
    ;;
  "run rerun")
    [ ! -e "$WORK/no-rerun" ] || exit 1
    [ ! -e "$WORK/rerun-fails-once" ] || { rm -f "$WORK/rerun-fails-once"; exit 1; }
    ;;
  "release view") cat "$WORK/assets" ;;
  "release edit") [ ! -e "$WORK/no-edit" ] ;;
  *) exit 1 ;;
esac
STUB
printf '#!/bin/sh\necho "$*" >>"%s/curl.calls"\ncat "%s/manifest" 2>/dev/null\n' "$WORK" "$WORK" >"$WORK/bin/curl"
chmod +x "$WORK/bin/gh" "$WORK/bin/curl"

# ci [NAME=value...] <action> [argument...]: nothing of this shell's environment reaches it (olc
# itself runs in GitHub Actions, whose variables would change what it prints).
ci() {
  local vars=()
  while [[ ${1:-} == *=* ]]; do vars+=("$1"); shift; done
  env -i PATH="$WORK/bin:$PATH" HOME="$WORK" GITHUB_REPOSITORY=o/r DOZO_RELEASE_POLL=0 \
    GITHUB_OUTPUT="$WORK/output" ${vars[@]+"${vars[@]}"} bash "$S" "$@" 2>&1
}
# plan_is <case> <deployed commit> <last line> [<output line>...]
plan_is() {
  local name=$1 out line
  echo "$2" >"$WORK/deployed"
  : >"$WORK/output"
  out=$(ci plan)
  [ "$(tail -n 1 <<<"$out")" = "$3" ] || bad "plan, $name: got '$out', want '$3'"
  shift 3
  for line in "$@"; do grep -qxF "$line" "$WORK/output" || bad "plan, $name: the outputs lack $line: $(tr '\n' ' ' <"$WORK/output")"; done
  [ $# -gt 0 ] || [ ! -s "$WORK/output" ] || bad "plan, $name: a run that releases nothing wrote outputs: $(tr '\n' ' ' <"$WORK/output")"
}

# --- plan ---
g init -q
# Upstream's history: U1 is the fork's start, U2 arrives by a sync merged between C3 and C4.
g commit -q --allow-empty -m "upstream one"
g checkout -q -b up && U2=$(g commit -q --allow-empty -m "upstream two" && g rev-parse HEAD) && g checkout -q -
g update-ref refs/remotes/origin/upstream-main "$U2"
printf '{\n  "name": "upstream",\n  "version": "1.2.0"\n}\n' >"$R/apps/desktop/package.json"
echo one >"$R/apps/api/a.ts"
echo notes >"$D/README.md"
C1=$(commit one dozo apps)
g tag "desktop-v$TREE" && g tag server-v1.0.0-7
cp "$HERE/release-ci.sh" "$S"
C2=$(commit "the release path" dozo)
g tag "desktop-v$NEXT"
echo more >"$D/README.md" && echo t >"$D/tests/t.sh"
C3=$(commit "notes and tests only" dozo)
mkdir -p "$R/infra/sandboxes/computer"
echo purchase >"$R/infra/sandboxes/computer/rakazo-page-browser"
GUARD=$(commit "the shared browser guard changes" infra)
g merge -q --no-ff -m "sync upstream" "$U2" || bad "the sync merge could not be made"
echo two >"$R/apps/api/a.ts"
C4=$(commit "the server changes" apps)
echo x >"$D/src/x.rs"
C5=$(commit "the app changes" dozo)
sed 's/^  "version": "[^"]*"/  "version": "9.0.0"/' "$HERE/tauri.conf.json" >"$D/tauri.conf.json"
C6=$(commit "a person raised the version" dozo)
cp "$HERE/tauri.conf.json" "$D/tauri.conf.json"
g update-ref refs/remotes/origin/main "$C6"
[ -n "$C1" ] && [ -n "$C6" ] || bad "the scratch repository could not be made"

printf '%s\n' "desktop-v$TREE" server-v1.0.0-7 server-v0.9.0 desktop-v0.0.1 >"$WORK/published"
plan_is "no deploy has passed" "" "DESKTOP-AUTO: FAIL (no successful dozo-deploy run on main: there is no gated commit to release)"
plan_is "before the release path" "$C1" "DESKTOP-AUTO: SKIP (production runs ${C1:0:12}, from before this release path: it starts with the first deploy that has it)"
plan_is "the first release" "$C4" "DESKTOP-AUTO: PLAN (desktop $NEXT2 with local server 1.2.0-8 (new) from ${C4:0:12})" \
  "sha=$C4" "desktop=$NEXT2" server=1.2.0-8 server_new=yes release=yes

# $NEXT is published from C2: C3 changed only the notes and the tests.
printf '%s\n' "desktop-v$TREE" "desktop-v$NEXT" server-v1.0.0-7 >"$WORK/published"
plan_is "nothing new" "$C3" "DESKTOP-AUTO: SKIP (nothing the app or its local server is built from changed between desktop-v$NEXT and ${C3:0:12})"
echo "$GUARD" >"$WORK/deployed"; : >"$WORK/output"
out=$(ci GITHUB_EVENT_NAME=workflow_dispatch plan)
grep -qx release=yes "$WORK/output" && grep -qx server_new=no "$WORK/output" ||
  bad "plan: the shared browser guard alone must rebuild the app with the published server: $out"
plan_is "an older commit in production" "$C1" "DESKTOP-AUTO: SKIP (production runs ${C1:0:12}, which does not contain desktop-v$NEXT)"
# Tags whose release never got published: their numbers are not used again, and they are no base.
g tag "desktop-v$NEXT2" "$C3" && g tag server-v1.2.0-8 "$C3"
plan_is "numbers are never used twice" "$C4" "DESKTOP-AUTO: PLAN (desktop $NEXT3 with local server 1.2.0-9 (new) from ${C4:0:12})" \
  "desktop=$NEXT3" server=1.2.0-9 server_new=yes
# The server of C4 is published: the app's own change ships with it, and no server is built.
g tag server-v1.2.0-9 "$C4"
printf '%s\n' "desktop-v$TREE" "desktop-v$NEXT" server-v1.0.0-7 server-v1.2.0-9 >"$WORK/published"
plan_is "the published server stays" "$C5" "DESKTOP-AUTO: PLAN (desktop $NEXT3 with local server 1.2.0-9 (as published) from ${C5:0:12})" \
  "desktop=$NEXT3" server=1.2.0-9 server_new=no
plan_is "the tree's version when it is ahead" "$C6" "DESKTOP-AUTO: PLAN (desktop 9.0.0 with local server 1.2.0-9 (as published) from ${C6:0:12})" desktop=9.0.0
# A scheduled run releases only after an upstream sync merged since the last published release.
g tag "desktop-v$NEXT3" "$C4"
printf '%s\n' "desktop-v$NEXT3" server-v1.2.0-9 >"$WORK/published"
plan_is "no sync since the last release" "$C5" "DESKTOP-AUTO: SKIP (no upstream sync merged between desktop-v$NEXT3 and ${C5:0:12})"
echo "$C5" >"$WORK/deployed"; : >"$WORK/output"
out=$(ci GITHUB_EVENT_NAME=workflow_dispatch plan)
[ "$(tail -n 1 <<<"$out")" = "DESKTOP-AUTO: PLAN (desktop ${TREE%.*}.$((${TREE##*.} + 4)) with local server 1.2.0-9 (as published) from ${C5:0:12})" ] ||
  bad "plan, a person's run: it must not wait for a sync: $out"
g update-ref -d refs/remotes/origin/upstream-main
plan_is "no upstream-main" "$C5" "DESKTOP-AUTO: FAIL (${C5:0:12} and origin/upstream-main share no commit (the checkout needs upstream-main))"
g update-ref refs/remotes/origin/upstream-main "$U2"
g tag -d "desktop-v$NEXT3" >/dev/null
g update-ref refs/remotes/origin/main "$C4"
plan_is "a commit that is not on main" "$C5" "DESKTOP-AUTO: FAIL ($C5, the last deployed commit, is not on main)"
grep 'runs?branch=main&' "$WORK/calls" | grep -q 'select(.conclusion == "success")' || bad "plan: it does not ask for the last successful dozo-deploy run on main"

# --- run ---
SHA=$C5
runs() { # <case> <server state> <desktop state> [NAME=value...]: prints the output; the calls are in $WORK/calls
  local server=$1 desktop=$2
  shift 2
  : >"$WORK/calls"
  printf '%s\n' "in_progress 1 " "$server" >"$WORK/state.1"
  printf '%s\n' "queued 1 " "in_progress 1 " "$desktop" >"$WORK/state.2"
  ci "SHA=$SHA" DESKTOP=1.2.3 SERVER=1.2.0-9 "$@" run
}
calls() { grep -vE '^run (list|view) |/jobs' "$WORK/calls" | cut -d' ' -f1-3 | tr '\n' '|'; }

out=$(runs "completed 1 success" "completed 1 success" SERVER_NEW=yes) || bad "run: failed on two good runs: $out"
[ "$(tail -n 1 <<<"$out")" = "DESKTOP-AUTO: PASS (desktop 1.2.3 with local server 1.2.0-9, from ${SHA:0:12}, is the latest release)" ] || bad "run: wrong last line: $out"
want="api repos/o/r/git/refs --silent|workflow run dozo-server-bundle.yml|release edit server-v1.2.0-9|api repos/o/r/git/refs --silent|workflow run dozo-desktop-release.yml|"
[ "$(calls)" = "$want" ] || bad "run: the server is not tagged, built and published before the app: $(calls)"
grep -qxF "api repos/o/r/git/refs --silent -f ref=refs/tags/server-v1.2.0-9 -f sha=$SHA" "$WORK/calls" &&
  grep -qxF "api repos/o/r/git/refs --silent -f ref=refs/tags/desktop-v1.2.3 -f sha=$SHA" "$WORK/calls" ||
  bad "run: the tags are not made on the planned commit: $(cat "$WORK/calls")"
grep -qxF "release edit server-v1.2.0-9 --repo o/r --draft=false --latest=false" "$WORK/calls" ||
  bad "run: the server's release could become the latest one, which the apps read their updates from"
grep -qxF "workflow run dozo-desktop-release.yml --repo o/r --ref desktop-v1.2.3 -f server=1.2.0-9" "$WORK/calls" ||
  bad "run: the desktop release is not started on its tag with the server version"
! grep -q 'release edit desktop-v' "$WORK/calls" || bad "run: it publishes the desktop release itself (the release workflow's checks do)"

out=$(runs "completed 1 failure" "completed 1 success" SERVER_NEW=yes) && bad "run: a server that did not build passed: $out"
case "$(tail -n 1 <<<"$out")" in
  "DESKTOP-AUTO: FAIL (local server 1.2.0-9: https://github.com/o/r/actions/runs/1 ended failure; no desktop release was started)") ;;
  *) bad "run: a failed server build is not named: $out" ;;
esac
! grep -q 'desktop-v\|release edit' "$WORK/calls" || bad "run: after a failed server build something else was tagged or published: $(cat "$WORK/calls")"

out=$(runs "completed 1 success" "completed 1 failure") && bad "run: a failed desktop release passed: $out"
case "$(tail -n 1 <<<"$out")" in
  "DESKTOP-AUTO: FAIL (desktop 1.2.3: https://github.com/o/r/actions/runs/2 ended failure; the latest release is unchanged)") ;;
  *) bad "run: a failed desktop release is not named: $out" ;;
esac
! grep -q 'server-v\|dozo-server-bundle' "$WORK/calls" || bad "run: a published server was tagged or built again: $(cat "$WORK/calls")"

touch "$WORK/no-tag"
out=$(runs "completed 1 success" "completed 1 success") && bad "run: a tag that could not be made passed: $out"
grep -q "tag desktop-v1.2.3 could not be made" <<<"$out" || bad "run: a refused tag is not named: $out"
! grep -q '^workflow run' "$WORK/calls" || bad "run: a workflow was started on a tag that does not exist"
rm -f "$WORK/no-tag"

# A job no runner took ends without a step: only then are the failed jobs run again.
T=$(printf '\t')
jobs() { # <attempt> <line...>: what the jobs of that attempt of the desktop run were
  local attempt=$1
  shift
  printf '%s\n' "9${T}success${T}Linux" "$@" "5${T}failure${T}Verdict" "0${T}skipped${T}Release" >"$WORK/jobs.$attempt"
}
reruns() { grep -c '^run rerun 2 --repo o/r --failed$' "$WORK/calls"; }
# retried <state after the server's and the first desktop line...>: a run with no server to build
retried() {
  : >"$WORK/calls"
  printf '%s\n' "$@" >"$WORK/state.2"
  ci "SHA=$SHA" DESKTOP=1.2.3 SERVER=1.2.0-9 run
}
jobs 1 "0${T}cancelled${T}macOS"
out=$(retried "completed 1 failure" "queued 2 " "in_progress 2 " "completed 2 success") || bad "run: a run whose Mac job no runner took was not run again to a pass: $out"
[ "$(reruns)" = 1 ] || bad "run: a job no runner took must be run again once here, was $(reruns) times: $out"
grep -q "no runner took macOS (no step ran): running the failed jobs again, attempt 2 of 4" <<<"$out" || bad "run: the second attempt is not said: $out"
[ "$(tail -n 1 <<<"$out")" = "DESKTOP-AUTO: PASS (desktop 1.2.3 with local server 1.2.0-9, from ${SHA:0:12}, is the latest release)" ] || bad "run: wrong last line after a second attempt: $out"

jobs 1 "7${T}failure${T}macOS"
out=$(retried "completed 1 failure") && bad "run: a Mac build that failed passed: $out"
[ "$(reruns)" = 0 ] || bad "run: a job in which a step ran was run again (a notarization could be sent twice)"
grep -q "runs/2 ended failure; the latest release is unchanged" <<<"$out" || bad "run: a build that failed is not said plainly: $out"
jobs 1 "0${T}cancelled${T}macOS" "10${T}failure${T}Windows"
out=$(retried "completed 1 failure") && bad "run: a failed Windows build beside an untaken Mac job passed: $out"
[ "$(reruns)" = 0 ] || bad "run: the failed jobs were run again although one of them had run steps"
jobs 1 "0${T}timed_out${T}macOS" "0${T}cancelled${T}Windows"
jobs 2 "0${T}cancelled${T}macOS"
out=$(retried "completed 1 failure" "queued 2 " "completed 2 failure" "queued 3 " "completed 3 success") || bad "run: two attempts no runner took, then a pass, failed: $out"
[ "$(reruns)" = 2 ] || bad "run: each attempt no runner took is run again, was $(reruns) times"
grep -q "no runner took macOS, Windows (no step ran)" <<<"$out" || bad "run: both jobs no runner took are not named: $out"
# A run a person cancelled leaves the same jobs without a step: it stays stopped.
jobs 1 "0${T}cancelled${T}macOS" "0${T}cancelled${T}Windows"
out=$(retried "completed 1 cancelled") && bad "run: a cancelled release passed: $out"
[ "$(reruns)" = 0 ] || bad "run: a release a person cancelled was started again"
grep -q "runs/2 ended cancelled" <<<"$out" || bad "run: a cancelled release is not said: $out"
# One refusal to start it again is asked again, not the end of the release.
jobs 1 "0${T}cancelled${T}macOS"
touch "$WORK/rerun-fails-once"
out=$(retried "completed 1 failure" "completed 1 failure" "queued 2 " "completed 2 success") || bad "run: one refused second start ended the release: $out"
[ "$(reruns)" = 2 ] || bad "run: a refused second start must be asked once more, was asked $(reruns) times"
# Bounded: the fourth attempt is the last.
for n in 1 2 3 4; do jobs "$n" "0${T}cancelled${T}macOS"; done
out=$(retried "completed 1 failure" "queued 2 " "completed 2 failure" "queued 3 " "completed 3 failure" "queued 4 " "completed 4 failure") && bad "run: a job no runner ever took passed: $out"
[ "$(reruns)" = 3 ] || bad "run: a run is started again at most 3 times, was $(reruns)"
[ "$(tail -n 1 <<<"$out")" = "DESKTOP-AUTO: FAIL (desktop 1.2.3: https://github.com/o/r/actions/runs/2: no runner took macOS in 4 attempts; the latest release is unchanged)" ] || bad "run: giving up is not said: $out"
# The run cannot be started again (the attempt never moves), and the jobs cannot be read.
jobs 1 "0${T}cancelled${T}macOS"
touch "$WORK/no-rerun"
out=$(retried "completed 1 failure") && bad "run: a run that could not be started again passed: $out"
grep -q "no runner took macOS, and the run could not be started again" <<<"$out" || bad "run: a refused second attempt is not said: $out"
rm -f "$WORK/no-rerun" "$WORK"/jobs.*
out=$(retried "completed 1 failure") && bad "run: a failed run whose jobs cannot be read passed: $out"
[ "$(reruns)" = 0 ] || bad "run: a run whose jobs cannot be read was run again"
out=$(ci SHA=main DESKTOP=1.2.3 SERVER=1.2.0-9 run) && bad "run: a commit that is not a full id was accepted: $out"

# --- tag ---
TREE_SERVER=$(sed -n 's/^const SERVER_VERSION: &str = "\(.*\)";$/\1/p' "$HERE/src/stack.rs")
# serves <newest published server> [<the version its manifest names>]
serves() {
  printf '%s\n' desktop-v0.0.1 server-v0.0.1-1 "server-v$1" >"$WORK/published"
  printf '{\n  "schema": 1,\n  "version": "%s"\n}\n' "${2:-$1}" >"$WORK/manifest"
  : >"$WORK/curl.calls"
}
serves "$TREE_SERVER"
out=$(ci tag "desktop-v$TREE") || bad "tag: the tree's own version was refused: $out"
grep -qF "/releases/download/server-v$TREE_SERVER/manifest.json" "$WORK/curl.calls" || bad "tag: the tree's server manifest is not asked for"
out=$(ci tag "desktop-v$NEXT") || bad "tag: a later version was refused: $out"
out=$(ci tag desktop-v0.0.1) && bad "tag: a version older than the tree's was accepted: $out"
for ref in main "v$NEXT" desktop-v1.2 "desktop-v$NEXT-rc1" "desktop-v$NEXT; echo x"; do
  out=$(ci tag "$ref") && bad "tag: '$ref' was accepted as a release tag: $out"
done
sed 's/^version = "[^"]*"$/version = "0.0.9"/' "$HERE/Cargo.toml" >"$D/Cargo.toml"
out=$(ci tag "desktop-v$NEXT") && bad "tag: a tree whose two version files differ was accepted: $out"
cp "$HERE/Cargo.toml" "$D/Cargo.toml"
# The local server: the newest published one, named by the run or else the tree's.
serves 9.9.9-99
out=$(ci tag "desktop-v$NEXT") && bad "tag: a tree whose server is older than the newest published one was accepted: $out"
grep -q "the newest published one is 9.9.9-99" <<<"$out" || bad "tag: an old server is not named with the newest: $out"
out=$(ci SERVER=9.9.9-99 tag "desktop-v$NEXT") || bad "tag: the newest published server, named by the run, was refused: $out"
out=$(ci SERVER=9.9.9-100 tag "desktop-v$NEXT") && bad "tag: a server that is not published was accepted: $out"
out=$(ci "SERVER=9.9.9-99; echo x" tag "desktop-v$NEXT") && bad "tag: a server version that is not one was accepted: $out"
serves 9.9.9-99 9.9.9-98
out=$(ci SERVER=9.9.9-99 tag "desktop-v$NEXT") && bad "tag: a manifest that names another version was accepted: $out"
serves 9.9.9-99
rm -f "$WORK/manifest"
printf '#!/bin/sh\nexit 22\n' >"$WORK/bin/curl"
out=$(ci SERVER=9.9.9-99 tag "desktop-v$NEXT") && bad "tag: a server whose manifest cannot be downloaded was accepted: $out"
printf '#!/bin/sh\necho "$*" >>"%s/curl.calls"\ncat "%s/manifest" 2>/dev/null\n' "$WORK" "$WORK" >"$WORK/bin/curl"
serves "$TREE_SERVER"

# --- stamp ---
# The real files, so a change of their layout fails here and not in a release.
for f in tauri.conf.json Cargo.toml Cargo.lock src/stack.rs; do cp "$D/$f" "$WORK/$(basename "$f").before"; done
changed() { diff "$WORK/$(basename "$1").before" "$D/$1" | grep -c '^>'; }
out=$(ci stamp 7.8.9) || bad "stamp: failed on the tree's own files: $out"
[ "$(changed tauri.conf.json)$(changed Cargo.toml)$(changed Cargo.lock)$(changed src/stack.rs)" = 1110 ] ||
  bad "stamp: without a server version it must change one line in each of the three version files and none in stack.rs"
grep -qxF '  "version": "7.8.9",' "$D/tauri.conf.json" || bad "stamp: tauri.conf.json does not carry the version"
[ "$(sed -n 's/^version = "\(.*\)"$/\1/p' "$D/Cargo.toml" | head -n 1)" = 7.8.9 ] || bad "stamp: Cargo.toml's package version is not the version"
[ "$(grep -A1 -xF 'name = "dozo-desktop"' "$D/Cargo.lock" | tail -n 1)" = 'version = "7.8.9"' ] || bad "stamp: Cargo.lock's own package is not at the version"
out=$(ci tag desktop-v7.8.9) || bad "stamp: the stamped tree does not pass the tag check: $out"
out=$(ci stamp 7.8.10 4.5.6-78) || bad "stamp: failed with a server version: $out"
[ "$(changed src/stack.rs)" = 2 ] || bad "stamp: a server version must change two lines of stack.rs, changed $(changed src/stack.rs)"
grep -qxF 'const SERVER_VERSION: &str = "4.5.6-78";' "$D/src/stack.rs" || bad "stamp: SERVER_VERSION is not the server version"
grep -q '^ *"https://github.com/[^/]*/[^/]*/releases/download/server-v4\.5\.6-78/manifest\.json"$' "$D/src/stack.rs" ||
  bad "stamp: the manifest's address does not name the server version"
for version in 1.2 v1.2.3 1.2.3-4 "1.2.3 x" ""; do
  out=$(ci stamp "$version") && bad "stamp: '$version' was accepted as a version: $out"
done
out=$(ci stamp 1.2.3 1.2.3) && bad "stamp: a server version without a revision was accepted: $out"
grep -v '^const SERVER_VERSION' "$WORK/stack.rs.before" >"$D/src/stack.rs"
cp "$WORK/tauri.conf.json.before" "$D/tauri.conf.json"
out=$(ci stamp 7.8.9 4.5.6-78) && bad "stamp: a stack.rs without SERVER_VERSION was stamped: $out"
[ ! -e "$D/src/stack.rs.stamp" ] || bad "stamp: a refused file leaves its scratch copy behind"
cp "$WORK/stack.rs.before" "$D/src/stack.rs"

# --- publish ---
ASSETS="Dozo-macOS.dmg Dozo-macOS.app.tar.gz Dozo-macOS.app.tar.gz.sig Dozo-Windows-x64-setup.exe Dozo-Windows-x64-setup.exe.sig Dozo-Linux-x86_64.AppImage Dozo-Linux-x86_64.AppImage.sig Dozo-Linux-amd64.deb Dozo-Linux-amd64.deb.sig latest.json SHA256SUMS.txt"
mkdir -p "$WORK/dist"
good() {
  tr ' ' '\n' <<<"$ASSETS" >"$WORK/assets"
  printf '{\n  "version": "1.2.3",\n  "platforms": {}\n}\n' >"$WORK/dist/latest.json"
  : >"$WORK/calls"
}
kept() { ! grep -q '^release edit' "$WORK/calls"; }

good
out=$(ci NOTARIZED=yes publish desktop-v1.2.3 "$WORK/dist") || bad "publish: a complete, notarized release was refused: $out"
grep -qxF "release edit desktop-v1.2.3 --repo o/r --draft=false --latest" "$WORK/calls" || bad "publish: the draft is not made the latest release: $(cat "$WORK/calls")"
for notarized in "" no; do
  good
  out=$(ci "NOTARIZED=$notarized" publish desktop-v1.2.3 "$WORK/dist") && bad "publish: a Mac app that is not notarized was published"
  kept || bad "publish: a Mac app that is not notarized was published"
  grep -q "macOS: the app is not notarized" <<<"$out" || bad "publish: the refusal does not name macOS: $out"
done
for file in $ASSETS; do
  good
  grep -vxF "$file" "$WORK/assets" >"$WORK/assets.less" && mv "$WORK/assets.less" "$WORK/assets"
  out=$(ci NOTARIZED=yes publish desktop-v1.2.3 "$WORK/dist") && bad "publish: published without $file"
  kept || bad "publish: published without $file"
  grep -q "lacks $file," <<<"$out" || bad "publish: the missing $file is not named: $out"
done
good
sed 's/1\.2\.3/1.2.2/' "$WORK/dist/latest.json" >"$WORK/dist/l" && mv "$WORK/dist/l" "$WORK/dist/latest.json"
out=$(ci NOTARIZED=yes publish desktop-v1.2.3 "$WORK/dist") && bad "publish: published with a latest.json of another version"
kept || bad "publish: published with a latest.json of another version"

# --- verdict ---
ALL=(VERSION_RESULT=success MACOS_RESULT=success WINDOWS_RESULT=success LINUX_RESULT=success RELEASE_RESULT=success GITHUB_REF_NAME=desktop-v1.2.3)
out=$(ci "${ALL[@]}" "GITHUB_STEP_SUMMARY=$WORK/summary" verdict) || bad "verdict: a run that published is not a pass: $out"
[ "$out" = "DESKTOP-RELEASE: PASS (desktop-v1.2.3 is the latest release)" ] || bad "verdict: wrong line: $out"
[ "$(cat "$WORK/summary")" = "$out" ] || bad "verdict: the line is not in the run's summary"
out=$(ci "${ALL[@]}" WINDOWS_RESULT=failure RELEASE_RESULT=skipped GITHUB_ACTIONS=true verdict) && bad "verdict: a failed Windows build passed"
[ "$(tail -n 1 <<<"$out")" = "DESKTOP-RELEASE: FAIL (desktop-v1.2.3: the Windows build failed, so nothing was published)" ] || bad "verdict: the failed system is not named: $out"
grep -q '^::error title=DESKTOP-RELEASE::' <<<"$out" || bad "verdict: a failure is not an annotation"
# A job no runner took is told from a build that failed: the first can be run again as it is.
jobs 3 "0${T}cancelled${T}macOS"
out=$(ci "${ALL[@]}" MACOS_RESULT=cancelled RELEASE_RESULT=skipped GITHUB_RUN_ID=2 GITHUB_RUN_ATTEMPT=3 verdict) && bad "verdict: a Mac job no runner took passed"
case "$out" in
  "DESKTOP-RELEASE: FAIL (desktop-v1.2.3: no runner took the macOS job and no step of it ran, so nothing was published; "*) ;;
  *) bad "verdict: a job no runner took is not told from a failed build: $out" ;;
esac
jobs 3 "7${T}cancelled${T}macOS"
out=$(ci "${ALL[@]}" MACOS_RESULT=cancelled RELEASE_RESULT=skipped GITHUB_RUN_ID=2 GITHUB_RUN_ATTEMPT=3 verdict) && bad "verdict: a cancelled Mac build passed"
grep -q "the macOS build failed" <<<"$out" || bad "verdict: a Mac build cancelled after a step is called untaken: $out"
jobs 3 "0${T}cancelled${T}macOS" "10${T}failure${T}Windows"
out=$(ci "${ALL[@]}" MACOS_RESULT=cancelled WINDOWS_RESULT=failure RELEASE_RESULT=skipped GITHUB_RUN_ID=2 GITHUB_RUN_ATTEMPT=3 verdict) && bad "verdict: a failed Windows build passed"
grep -q "the Windows build failed" <<<"$out" || bad "verdict: a failed build beside an untaken job is not the one named: $out"
rm -f "$WORK"/jobs.*
out=$(ci "${ALL[@]}" MACOS_RESULT=cancelled LINUX_RESULT=failure RELEASE_RESULT=skipped verdict) && bad "verdict: two failed builds passed"
grep -q "the macOS, Linux build failed" <<<"$out" || bad "verdict: two failed systems are not both named: $out"
out=$(ci "${ALL[@]}" RELEASE_RESULT=failure verdict) && bad "verdict: a release that was not published passed"
grep -q "all three built, but the release was not published" <<<"$out" || bad "verdict: an unpublished release is not said: $out"
out=$(ci "${ALL[@]}" VERSION_RESULT=failure MACOS_RESULT=skipped WINDOWS_RESULT=skipped LINUX_RESULT=skipped RELEASE_RESULT=skipped verdict) && bad "verdict: a refused tag passed"
grep -q "the tag check failed" <<<"$out" || bad "verdict: a refused tag is not said: $out"
ci bogus >/dev/null
[ $? -eq 64 ] || bad "usage: an unknown action must exit 64"

# --- the workflows ---
# What keeps the signing keys where they belong and an unfinished release away from every installed
# app; a change here is a decision, not a cleanup.
auto=$(grep -v '^ *#' "$AUTO" 2>/dev/null) || bad "workflow: $AUTO is missing"
release=$(grep -v '^ *#' "$RELEASE" 2>/dev/null) || bad "workflow: $RELEASE is missing"
for wf in "$auto" "$release"; do
  name=$(sed -n 's/^name: //p' <<<"$wf")
  ! grep -q 'pull_request' <<<"$wf" || bad "$name: it must never run for a pull request"
  grep -qx 'permissions: {}' <<<"$wf" || bad "$name: the top-level permissions are not empty"
  grep -qx '  cancel-in-progress: false' <<<"$wf" || bad "$name: a running release could be cancelled by a newer one"
  [ "$(grep -c 'uses: actions/checkout@' <<<"$wf")" = "$(grep -c '^          persist-credentials: false$' <<<"$wf")" ] || bad "$name: a checkout leaves its token in .git/config"
  ! grep 'uses:' <<<"$wf" | grep -qvE 'uses: [^@ ]+@[0-9a-f]{40} # v[0-9]' || bad "$name: an action is not pinned to a full commit with its version"
done
grep -qxF "    if: github.ref == 'refs/heads/main' && (github.event_name == 'workflow_dispatch' || vars.DOZO_AUTO_DESKTOP_RELEASE == 'on')" <<<"$auto" ||
  bad "auto: the plan does not wait for main and DOZO_AUTO_DESKTOP_RELEASE=on (or a person's run)"
grep -qx '  group: dozo-desktop-auto-release' <<<"$auto" || bad "auto: two releases could run side by side"
[ "$(grep -c '^    needs: plan$' <<<"$auto")" = 1 ] && grep -qxF "    if: needs.plan.outputs.release == 'yes'" <<<"$auto" ||
  bad "auto: the release job does not wait for a plan that says yes"
! grep -q 'secrets\.\|environment:' <<<"$auto" || bad "auto: it reads a secret or names an environment (it runs on main, with its own token only)"
! sed -n '1,/^  release:$/p' <<<"$auto" | grep -q ': write' || bad "auto: the plan job can write"
[ "$(grep -c '^    environment: desktop-release$' <<<"$release")" = 3 ] || bad "release: the three builds, and only they, use the desktop-release environment"
# shellcheck disable=SC2016 # the workflow's own text, not this shell's variables
grep -qF 'git merge-base --is-ancestor "$GITHUB_SHA" origin/main' <<<"$release" || bad "release: a tag on a commit that is not on main would be built"
[ "$(grep -c '^    needs: version$' <<<"$release")" = 3 ] || bad "release: a build does not wait for the tag check"
grep -qx '    needs: \[macos, windows, linux\]' <<<"$release" || bad "release: publishing does not wait for all three builds"
for job in version release verdict; do
  ! sed -n "/^  $job:\$/,/^  [a-z]*:\$/p" <<<"$release" | grep -q 'secrets\.' || bad "release: the $job job reads a secret"
done
[ "$(grep -c 'contents: write' <<<"$release")" = 1 ] || bad "release: more than the Release job can write"
! grep -q 'actions: write' <<<"$release" || bad "release: a job of the release can start or re-run workflows (only the scheduled run does)"
sed -n '/^  verdict:$/,$p' <<<"$release" | grep -qx '      actions: read' || bad "release: the verdict cannot tell a job no runner took from a failed build"
[ "$(grep -c 'actions: write' <<<"$auto")" = 1 ] || bad "auto: exactly the release job starts and re-runs workflows"
# The Mac build's answer has to reach the publish step: the stapled ticket, the step's output, the
# job's output, and the Release job reading it.
# shellcheck disable=SC2016 # the workflow's own text, not this shell's variables
grep -qF 'if xcrun stapler validate "$out/Dozo.app"; then' <<<"$release" &&
  grep -qF 'echo "notarized=yes" >> "$GITHUB_OUTPUT"' <<<"$release" &&
  [ "$(grep -c '^        id: build$' <<<"$release")" = 1 ] &&
  grep -qxF '      notarized: ${{ steps.build.outputs.notarized }}' <<<"$release" &&
  grep -qxF '          NOTARIZED: ${{ needs.macos.outputs.notarized }}' <<<"$release" ||
  bad "release: whether the Mac app is notarized does not reach the publish step"
# The server check runs before the builds, with the run's server version.
# shellcheck disable=SC2016
sed -n '/^  version:$/,/^  macos:$/p' <<<"$release" | grep -qxF '          SERVER: ${{ inputs.server }}' ||
  bad "release: the tag check does not see the run's server version"
[ "$(grep -c 'bash release-ci.sh stamp "${GITHUB_REF_NAME#desktop-v}" "$SERVER"' <<<"$release")" = 3 ] ||
  bad "release: a build does not take its version from the tag"

[ "$FAILED" -eq 0 ] && echo "[release.test] PASS"
exit "$FAILED"

#!/usr/bin/env bash
# Gates: olc (fast, offline once the Node image is local, <30s) and qa (full).
# Usage: gate.sh olc|qa|unit|checks|budget. Exit 0 pass, 2 any failed gate, 64 usage, 130/143 interrupted.
# `upstream-edits <base> [tree]` prints the upstream files that differ from <base> (shared with
# sync.sh); it is not a gate. What each gate runs and every variable: dozo/docker/README.md.
# `unit` runs the fork's own dozo-*.test.ts(x) on the branded staged tree, with a coverage floor.
# `checks` runs upstream's repository checks (scripts/checks) on the branded staged tree.
# `budget` measures the web startup budget on the branded web build in the dozo-web image.
# `qa` runs olc, stage, brand, checks, unit, build, budget, up, smoke, down as logged, timed steps (see qa()).
set -uo pipefail
# shellcheck source=SCRIPTDIR/lock.sh
# shellcheck disable=SC1091 # only followed when shellcheck runs with -x
. "$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/lock.sh"
# shellcheck source=SCRIPTDIR/unit-tree.sh
# shellcheck disable=SC1091 # only followed when shellcheck runs with -x
. "$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/unit-tree.sh"
SELF="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/$(basename "${BASH_SOURCE[0]}")"
ROOT="$(cd "$(dirname "$SELF")/../.." && pwd)"
PWD0="$PWD"
cd "$ROOT" || exit 2
NODE_IMAGE="${DOZO_NODE_IMAGE:-node:24.24-slim}"
STAGE="${DOZO_STAGE_DIR:-$ROOT/dozo/.stage}"
# Docker reads a relative -v source as a named volume: make it absolute once (against the caller's
# directory) and pass it on to build.sh.
case "$STAGE" in /*) ;; *) STAGE="$PWD0/${STAGE#./}" ;; esac
export DOZO_STAGE_DIR="$STAGE"
LOGS="$STAGE/logs"
FAILS=()
PARTIAL=""
partial() { PARTIAL="${PARTIAL:+$PARTIAL; }$1"; }
# A variable that changes what a gate checks makes its verdict partial, whoever set it.
for v in DOZO_STAGE_REF DOZO_UNIT_SRC DOZO_COVERAGE_MIN DOZO_BRAND_COVERAGE_MIN; do [ -z "${!v:-}" ] || partial "$v set"; done
# Fork-owned tests live inside upstream dirs as dozo-*.test.ts(x). The unit step expects as many in
# the staged tree as the committed tree has (counted there, never written here), so a deleted test
# fails; deleting one on purpose means committing the deletion.
# Coverage floor (percent) for lines, branches and functions of the fork's own code.
COV_MIN="${DOZO_COVERAGE_MIN:-90}"
# The brand codemod's own floor (percent), per file and overall. Just under what it measures today
# (100 lines, 98.9 branches, 100 functions); a separate variable so the web unit floor is unaffected.
BRAND_COV_MIN="${DOZO_BRAND_COVERAGE_MIN:-97}"
# The pristine upstream ref the upstream-edit check compares with. Unset: the fresher of the local
# upstream-main and origin/upstream-main (pick_upstream_ref); set: that ref as given (tests only).
UP_OVERRIDE="${DOZO_UPSTREAM_REF:-}"
UP_LOCAL="upstream-main"
UP_REMOTE="origin/upstream-main"
# The upstream file the fork may edit inside the marked block at its top (the other exception: below).
README_FILE="README.md"
README_START="<!-- dozo:fork-notice:start -->"
README_END="<!-- dozo:fork-notice:end -->"
# The second exception (dozo/AGENTS.md, Invariants): GitHub reads the "New issue" forms from these
# paths only, so the fork replaces upstream's whole. Exact names, never a pattern: a neighbour is
# still upstream's. Replacing is allowed; deleting or retyping one is not (dozo/SYNC.md).
OWNED_FILES=(.github/ISSUE_TEMPLATE/config.yml .github/ISSUE_TEMPLATE/bug.yml .github/ISSUE_TEMPLATE/self-host.yml)
# Upstream's workflows as reviewed: one that is not listed arrives enabled after a sync (dozo/SYNC.md).
WORKFLOW_LIST="dozo/upstream-workflows.txt"
# What an owned file must not say again: it is ours so that nothing in it points at upstream.
UPSTREAM_NAME="rakazo"
fail() { FAILS+=("$1"); echo "[gate] FAIL: $1"; }
now() { date +%s; }

# Every container this run starts has --init (so TERM reaches PID 1), a name unique to the run and a
# label, and on_exit/on_signal remove whatever carries the label: a killed `docker run` client
# leaves its container running otherwise. The label, not a variable, so a call inside $( ) counts.
RUN_ID="gate-$$"
drun() { local kind="$1"; shift; docker run --init --rm --name "dozo-$kind-$$" --label "dozo.run=$RUN_ID" "$@"; }
rm_run_containers() {
  local ids f
  ids=(); while IFS= read -r f; do ids+=("$f"); done < <(docker ps -aq --filter "label=dozo.run=$RUN_ID" 2>/dev/null)
  [ "${#ids[@]}" -eq 0 ] || docker rm -f "${ids[@]}" >/dev/null 2>&1 || true
}
# Wait until $1 is gone, however many trapped signals cut a `wait` short; the exit status is in
# WAIT_RC. A second Ctrl-C during cleanup must not leave the child running while we report failure.
# `wait` runs at least once: a child that already exited and was reaped has no process left for
# `kill -0` to find, and a loop that tests first would report 0 for a step that failed. A status
# above 128 may be a signal that cut the wait short after the child ended: ask once more (a status
# already collected answers 127, or the same status again on bash 3.2, so it never overwrites).
# The same function is in dozo/e2e/run.sh.
WAIT_RC=0
wait_gone() {
  local rc again
  while :; do wait "$1"; rc=$?; kill -0 "$1" 2>/dev/null || break; done
  if [ "$rc" -gt 128 ]; then wait "$1"; again=$?; [ "$again" -eq 127 ] || rc=$again; fi
  WAIT_RC=$rc
}

# A skipped check must never end in PASS: CI pulls the image and fails if it cannot, a local run
# fails with the one command that fixes it (olc stays offline and fast once the image is cached).
node_image() {
  docker image inspect "$NODE_IMAGE" >/dev/null 2>&1 && return 0
  # No daemon is not a missing image: a pull hint would send the reader the wrong way.
  docker info >/dev/null 2>&1 || { fail "cannot reach the Docker daemon (is it running, and may this user use it?)"; return 1; }
  if [ -n "${CI:-}" ]; then
    echo "[gate] CI: pulling $NODE_IMAGE"
    docker pull -q "$NODE_IMAGE" >/dev/null && return 0
    fail "cannot pull $NODE_IMAGE"; return 1
  fi
  fail "$NODE_IMAGE not present locally; run: docker pull $NODE_IMAGE"; return 1
}

# Print the coverage rows (and the tool's own threshold errors) that are below the floor ($1,
# default the web unit floor). Field 1 is the file name and the last field the uncovered lines, so
# only fields 2..NF-1 are numbers to compare; directory rows have empty number fields.
coverage_misses() { # stdin = tool output
  awk -F'|' -v min="${1:-$COV_MIN}" '
    /does not meet|threshold/ { print; next }
    NF >= 4 { for (i = 2; i < NF; i++) if ($i ~ /^[[:space:]]*[0-9]+([.][0-9]+)?[[:space:]]*$/ && $i + 0 < min) { print; break } }'
}

# Names ($@) that no row of the coverage table on stdin lists: a source file that no test imports
# never appears in the report, so a global threshold cannot see it.
coverage_unlisted() {
  awk -F'|' -v names="$*" '
    BEGIN { n = split(names, want, " ") }
    NF >= 4 && $2 ~ /[0-9]/ { f = $1; sub(/[ \t]+$/, "", f); sub(/.*[ \t]/, "", f); seen[f] = 1 }
    END { for (i = 1; i <= n; i++) if (!(want[i] in seen)) print want[i] }'
}

# True when the root README (of tree-ish $2, default the working tree), with the marked fork-notice
# block and the one blank line after it removed, equals upstream's README at the merge base ($1). A
# missing end marker strips the rest of the file, so it differs; a README that upstream does not
# have is ours.
readme_outside_block() {
  git cat-file -e "$1:$README_FILE" 2>/dev/null || return 0
  { if [ -n "${2:-}" ]; then git show "$2:$README_FILE" 2>/dev/null; else cat "$README_FILE" 2>/dev/null; fi; } \
    | awk -v s="$README_START" -v e="$README_END" '
    $0 == s { skip = 1; next }
    $0 == e { skip = 0; blank = 1; next }
    skip { next }
    blank && $0 == "" { blank = 0; next }
    { blank = 0; print }' | cmp -s - <(git show "$1:$README_FILE")
}

# dozo/AGENTS.md: the fork edits no upstream file but the marked block of the root README.md and the
# owned issue forms ($OWNED_FILES: a changed one is ours, a deleted or retyped one is listed). Prints
# the files that differ from upstream's commit $1 (edited, deleted, retyped; added files are ours),
# one per line, in tree-ish $2 or, without it, in the working tree. The one computation behind both
# `make olc` and sync.sh's fork-health count (`gate.sh upstream-edits <base> [tree]`). Exit 2 when
# git cannot compute it.
upstream_edits() {
  local base="${1:-}" tree="${2:-}" bad gone
  [ -n "$base" ] || { echo "usage: $0 upstream-edits <base-commit> [tree-ish]" >&2; return 64; }
  bad=$(git diff --name-only --no-renames --diff-filter=MDT "$base" ${tree:+"$tree"} -- . ':!dozo' ':!Makefile') || return 2
  gone=$(git diff --name-only --no-renames --diff-filter=DT "$base" ${tree:+"$tree"} -- "${OWNED_FILES[@]}") || return 2
  local keep=(-e "$README_FILE") f
  for f in "${OWNED_FILES[@]}"; do keep+=(-e "$f"); done
  bad=$(printf '%s\n' "$bad" | grep -vxF "${keep[@]}" || true)
  [ -z "$gone" ] || bad=$(printf '%s\n%s' "$bad" "$(printf '%s\n' "$gone" | sed 's/$/ (owned issue form deleted or retyped)/')")
  # The stage drops the root Makefile as the fork's own: one in upstream would be shadowed unnoticed.
  ! git cat-file -e "$base:Makefile" 2>/dev/null || bad=$(printf '%s\nMakefile (upstream has a root Makefile: the fork'"'"'s shadows it and the stage deletes it)' "$bad")
  readme_outside_block "$base" "$tree" || bad=$(printf '%s\n%s' "$bad" "$README_FILE (outside the fork-notice block)")
  printf '%s\n' "$bad" | sed '/^$/d'
}

# The owned issue forms (working tree) that name upstream: a sync resolved with upstream's side, or
# a line of upstream's that merged in cleanly, would send our users' reports to upstream again.
owned_naming_upstream() {
  local f
  for f in "${OWNED_FILES[@]}"; do [ ! -f "$f" ] || ! grep -qi "$UPSTREAM_NAME" "$f" || echo "$f"; done
}

# The workflow files in $2 that are not named dozo-* and not listed in $1 (one name per line).
upstream_workflows_unlisted() { # $1 = list, $2 = workflows directory
  local f
  for f in "$2"/*.yml "$2"/*.yaml; do
    [ -f "$f" ] || continue
    f=${f##*/}
    case "$f" in dozo-*) continue ;; esac
    grep -qxF -- "$f" "$1" || echo "$f"
  done
}

# Each shell script is syntax-checked by its own interpreter (a #!/bin/sh script is not bash).
syntax_check() { # $1 = script
  local sh="bash"
  case "$(head -n 1 "$1")" in '#!/bin/sh'*|'#!/usr/bin/env sh'*) sh="sh" ;; esac
  if "$sh" -n "$1"; then echo "[olc] $sh -n $1 ok"; else fail "syntax $1"; fi
}

# `olc` runs its independent steps side by side (each in a subshell with its output in a file) and
# prints them in the order they started, so the gate takes as long as its slowest step, not the sum.
# A step's failures travel back in a file, since a subshell cannot add to FAILS. No check is dropped.
OLC_STEPS=(syntax compose previewrouter deploylock hosthealth buildlimit deployship deployci relaydeploy desktoprelease iosrelease ioscert imageprune tunnel nodecheck brandtests e2ehelpers mobilecfg deps cli syncagent syncpublish verdict threadsowner bundle rules leak)
OLC_NODE_STEPS=(nodecheck brandtests e2ehelpers mobilecfg deps cli verdict threadsowner bundle rules leak)
olc_job_end() { # $1 = step name, last line of its subshell: hands its failures to the parent
  # Written whole to a temporary file and moved into place: a failed write (full disk) leaves no
  # file, which the parent reports as "did not finish" (red), never as an empty list (green).
  local f tmp="$OLC_TMP/$1.fails.tmp"
  echo "$((SECONDS - OLC_T0))" > "$OLC_TMP/$1.secs" 2>/dev/null || true
  { for f in ${FAILS[@]+"${FAILS[@]}"}; do printf '%s\n' "$f"; done; } > "$tmp" 2>/dev/null \
    && mv "$tmp" "$OLC_TMP/$1.fails" 2>/dev/null || rm -f "$tmp" 2>/dev/null || true
}
olc_collect() {
  local n f p
  # Each step's own job, never a bare `wait`: bash 5.3 also waits there for the last process
  # substitution, and once that one was reaped it loops on "is not a child of this shell" forever.
  # `jobs -p` can still list that reaped one: its single complaint is noise.
  for p in $(jobs -p); do wait "$p" 2>/dev/null; done
  for n in "${OLC_STEPS[@]}"; do
    # Every step leaves its failures file (empty = passed). Without one: a step with no output file
    # never started, which is allowed only for the Node steps when the main shell already failed
    # for lack of an image or files (OLC_UNSTARTED_OK); anywhere else a step that did not run
    # (its output file could not be created) must not pass by being absent.
    if [ ! -f "$OLC_TMP/$n.fails" ] && [ ! -f "$OLC_TMP/$n.out" ]; then
      case " ${OLC_NODE_STEPS[*]} " in *" $n "*) [ "${OLC_UNSTARTED_OK:-0}" = 1 ] && continue ;; esac
      fail "$n: the step did not start"; continue
    fi
    cat "$OLC_TMP/$n.out" 2>/dev/null
    if [ -f "$OLC_TMP/$n.fails" ]; then while IFS= read -r f; do [ -z "$f" ] || FAILS+=("$f"); done < "$OLC_TMP/$n.fails"
    else fail "$n: the step did not finish"; fi
  done
  echo "[olc] step times: $(olc_times)"
  rm -rf "$OLC_TMP"
}
# Each finished step with its seconds, slowest first; a qa timeout names the steps still running.
olc_times() {
  local n
  for n in "${OLC_STEPS[@]}"; do [ ! -f "$OLC_TMP/$n.secs" ] || echo "$(cat "$OLC_TMP/$n.secs") $n"; done \
    | sort -rn | awk '{ printf "%s%s %ss", (NR > 1 ? ", " : ""), $2, $1 }'
}
olc_unfinished() {
  local n
  [ -n "${OLC_TMP:-}" ] && [ -d "$OLC_TMP" ] || return 0
  for n in "${OLC_STEPS[@]}"; do [ ! -f "$OLC_TMP/$n.out" ] || [ -f "$OLC_TMP/$n.secs" ] || printf '%s ' "$n"; done
}
olc() {
  local s out f tests report low missing brand_src rc e2e_tests mjs
  OLC_T0=$SECONDS
  OLC_TMP=$(mktemp -d "${TMPDIR:-/tmp}/dozo-olc-XXXXXX") || { fail "olc: cannot create its scratch directory under ${TMPDIR:-/tmp}"; return 0; }
  # Every shell script under dozo/ (docker, sync, e2e/run.sh, brand assets), found, not listed, so a
  # new one is covered. The e2e .ts files have no cheap check (node --check cannot strip types, tsc
  # is not in the image): Playwright compiles them when `make e2e` runs. The macOS app's toolchain
  # and build output (dozo/desktop/.toolchain, target: git-ignored, third-party) are not ours to check,
  # nor are the iOS build's (dozo/mobile/.toolchain, .build).
  ( FAILS=()
  while IFS= read -r s; do syntax_check "$s"; done \
    < <(find dozo \( -path dozo/.stage -o -name node_modules -o -path dozo/desktop/.toolchain -o -path dozo/desktop/target -o -path dozo/mobile/.toolchain -o -path dozo/mobile/.build \) -prune -o -type f -name '*.sh' -print | sort)
    olc_job_end syntax) > "$OLC_TMP/syntax.out" 2>&1 &
  # What the production compose layer gives the panel: trusted proxies, the closed plugin form, the
  # origin allowlist and the app's Referrer-Policy, from `docker compose config` (about a second).
  ( FAILS=()
  if out=$(bash dozo/deploy/compose.deploy.test.sh 2>&1); then echo "[olc] compose layer ok (dozo/deploy/compose.deploy.test.sh)"
  else printf '%s\n' "$out"; fail "compose layer (dozo/deploy/compose.deploy.test.sh)"; fi
    olc_job_end compose) > "$OLC_TMP/compose.out" 2>&1 &
  # The port preview router through a real Traefik, the proxy's version: which hosts it takes from
  # the other sites on the same proxy, previews off and on (about 5 seconds, two cached images).
  ( FAILS=()
  if out=$(bash dozo/deploy/preview-router.traefik.test.sh 2>&1); then echo "[olc] preview router ok (dozo/deploy/preview-router.traefik.test.sh)"
  else printf '%s\n' "$out"; fail "preview router (dozo/deploy/preview-router.traefik.test.sh)"; fi
    olc_job_end previewrouter) > "$OLC_TMP/previewrouter.out" 2>&1 &
  # The deploy lock on the host (one deploy at a time): taking, waiting, stale, release, signal,
  # with `remote` pointed at the local shell (no ssh, about 15 seconds).
  ( FAILS=()
  if out=$(bash dozo/deploy/deploy-lock.test.sh 2>&1); then echo "[olc] deploy lock ok (dozo/deploy/deploy-lock.test.sh)"
  else printf '%s\n' "$out"; fail "deploy lock (dozo/deploy/deploy-lock.test.sh)"; fi
    olc_job_end deploylock) > "$OLC_TMP/deploylock.out" 2>&1 &
  # The host health job's disk, memory-kill, swap, computer and image checks, with stub docker, df and
  # journalctl and a fake meminfo (a few seconds).
  ( FAILS=()
  if out=$(bash dozo/deploy/host-jobs.test.sh 2>&1); then echo "[olc] host health ok (dozo/deploy/host-jobs.test.sh)"
  else printf '%s\n' "$out"; fail "host health (dozo/deploy/host-jobs.test.sh)"; fi
    olc_job_end hosthealth) > "$OLC_TMP/hosthealth.out" 2>&1 &
  # The image build's resource limit on the host (slice, read-back, not-limited lines, flag on every
  # build, refused settings), with stub systemctl, docker and id and a temporary cgroup tree.
  ( FAILS=()
  if out=$(bash dozo/deploy/deploy-build-limit.test.sh 2>&1); then echo "[olc] build limit ok (dozo/deploy/deploy-build-limit.test.sh)"
  else printf '%s\n' "$out"; fail "build limit (dozo/deploy/deploy-build-limit.test.sh)"; fi
    olc_job_end buildlimit) > "$OLC_TMP/buildlimit.out" 2>&1 &
  # Building here and sending to the host: only missing layers sent, ids checked, refusals before
  # any build, cut and damaged transfers, local cleanup, lock order in deploy.sh (stub docker).
  ( FAILS=()
  if out=$(bash dozo/deploy/deploy-ship.test.sh 2>&1); then echo "[olc] deploy ship ok (dozo/deploy/deploy-ship.test.sh)"
  else printf '%s\n' "$out"; fail "deploy ship (dozo/deploy/deploy-ship.test.sh)"; fi
    olc_job_end deployship) > "$OLC_TMP/deployship.out" 2>&1 &
  # The unattended deploy (dozo-deploy workflow): the settings and pinned host key it writes, when it
  # rolls back and to which tag, no container log in a public log, the workflow's own guards (stubs).
  ( FAILS=()
  if out=$(bash dozo/deploy/deploy-ci.test.sh 2>&1); then echo "[olc] deploy ci ok (dozo/deploy/deploy-ci.test.sh)"
  else printf '%s\n' "$out"; fail "deploy ci (dozo/deploy/deploy-ci.test.sh)"; fi
    olc_job_end deployci) > "$OLC_TMP/deployci.out" 2>&1 &
  # The unattended relay deploy (dozo-relay-deploy workflow): the look before and after, when it
  # rolls back and to which version, the workflow's own guards (stub wrangler and curl).
  ( FAILS=()
  if out=$(bash dozo/relay/worker/deploy-ci.test.sh 2>&1); then echo "[olc] relay deploy ok (dozo/relay/worker/deploy-ci.test.sh)"
  else printf '%s\n' "$out"; fail "relay deploy (dozo/relay/worker/deploy-ci.test.sh)"; fi
    olc_job_end relaydeploy) > "$OLC_TMP/relaydeploy.out" 2>&1 &
  # The unattended desktop release (dozo-desktop-auto-release and dozo-desktop-release): what is
  # released and under which versions, the server before the app, the version written into the
  # tree's own files, when a draft is published, the workflows' own guards (stub gh, a few seconds).
  ( FAILS=()
  if out=$(bash dozo/desktop/release-ci.test.sh 2>&1); then echo "[olc] desktop release ok (dozo/desktop/release-ci.test.sh)"
  else printf '%s\n' "$out"; fail "desktop release (dozo/desktop/release-ci.test.sh)"; fi
    olc_job_end desktoprelease) > "$OLC_TMP/desktoprelease.out" 2>&1 &
  # The unattended iOS release (dozo-mobile-ios workflow): which commit it takes, when it builds
  # nothing, that a skipped build is no pass, what it leaves on disk, the workflow's own guards (stubs).
  ( FAILS=()
  if out=$(bash dozo/mobile/release-ci.test.sh 2>&1); then echo "[olc] ios release ok (dozo/mobile/release-ci.test.sh)"
  else printf '%s\n' "$out"; fail "ios release (dozo/mobile/release-ci.test.sh)"; fi
    olc_job_end iosrelease) > "$OLC_TMP/iosrelease.out" 2>&1 &
  # The distribution certificate's renewal (dozo-ios-cert workflow): when it renews, the .p12 it
  # stores and checks, what it revokes, what it leaves on disk, the workflow's guards (stub App
  # Store Connect and gh, a made-up CA, real openssl; about 15 seconds).
  ( FAILS=()
  if out=$(bash dozo/mobile/ios-cert.test.sh 2>&1); then echo "[olc] ios certificate ok (dozo/mobile/ios-cert.test.sh)"
  else printf '%s\n' "$out"; fail "ios certificate (dozo/mobile/ios-cert.test.sh)"; fi
    olc_job_end ioscert) > "$OLC_TMP/ioscert.out" 2>&1 &
  # The exit code each workflow step reads: no pipe's status read without pipefail in any dozo-*
  # workflow, and dozo-sync's publish verdict from check.mjs's exit code alone (stub git and node).
  ( FAILS=()
  if out=$(bash dozo/sync-agent/publish.test.sh 2>&1); then echo "[olc] sync publish verdict ok (dozo/sync-agent/publish.test.sh)"
  else printf '%s\n' "$out"; fail "sync publish verdict (dozo/sync-agent/publish.test.sh)"; fi
    olc_job_end syncpublish) > "$OLC_TMP/syncpublish.out" 2>&1 &
  # The host's old-image cleanup after a release: newest N kept, containers' images (stopped too)
  # kept, other projects untouched, never forced, a failure never fails the release (stub docker).
  ( FAILS=()
  if out=$(bash dozo/deploy/image-prune.test.sh 2>&1); then echo "[olc] image prune ok (dozo/deploy/image-prune.test.sh)"
  else printf '%s\n' "$out"; fail "image prune (dozo/deploy/image-prune.test.sh)"; fi
    olc_job_end imageprune) > "$OLC_TMP/imageprune.out" 2>&1 &
  # The opt-in Cloudflare Tunnel step of the installer: its refusals, .env writes, no token in any
  # output, and the overlay against upstream's compose file (offline, docker stub, about a second).
  ( FAILS=()
  if out=$(bash infra/compose/dozo-install-cloudflare.smoke.sh 2>&1); then echo "[olc] tunnel installer step ok (infra/compose/dozo-install-cloudflare.smoke.sh)"
  else printf '%s\n' "$out"; fail "tunnel installer step (infra/compose/dozo-install-cloudflare.smoke.sh)"; fi
    olc_job_end tunnel) > "$OLC_TMP/tunnel.out" 2>&1 &
  mjs=(); while IFS= read -r f; do mjs+=("$f"); done < <(find dozo \( -path dozo/.stage -o -name node_modules -o -path dozo/desktop/.toolchain -o -path dozo/desktop/target -o -path dozo/mobile/.toolchain -o -path dozo/mobile/.build \) -prune -o -type f -name '*.mjs' -print 2>/dev/null)
  OLC_UNSTARTED_OK=0   # 1 once the main shell has failed instead of starting the Node steps
  if [ "${#mjs[@]}" -eq 0 ]; then fail "no .mjs files under dozo/: nothing to check with node"; OLC_UNSTARTED_OK=1
  elif node_image; then
    ( FAILS=()
    if printf '%s\0' "${mjs[@]}" | drun node-check -i -v "$ROOT:/r:ro" -w /r "$NODE_IMAGE" xargs -0 -n 1 node --check; then
      echo "[olc] node --check ${#mjs[@]} files ok"
    else fail "node --check"; fi
      olc_job_end nodecheck) > "$OLC_TMP/nodecheck.out" 2>&1 &
    ( FAILS=()
    tests=$(find dozo/brand -type f -name '*.test.*' -print -quit 2>/dev/null)  # captured: `find | grep -q` can SIGPIPE under pipefail
    if [ -n "$tests" ]; then
      # Quiet on success; on failure the whole output is the reason. Node's thresholds are global, so
      # the table is also read per file: a file under the floor, and a source file that no test
      # imports (it never appears in the table), fail even when the totals are fine. The test files
      # are split by topic (Node runs one process per file); `*.test-support.mjs` holds their shared
      # fixtures and is neither a pinned module nor in the coverage report.
      brand_src=(); while IFS= read -r f; do brand_src+=("$f"); done < <(find dozo/brand -maxdepth 1 -type f -name '*.mjs' ! -name '*.test.mjs' ! -name '*.test-support.mjs' -exec basename {} \; | sort)
      out=$(drun brand-test --user "$(id -u):$(id -g)" -v "$ROOT:/r:ro" -w /r "$NODE_IMAGE" node --test --experimental-test-coverage \
        --test-coverage-exclude='dozo/brand/*.test-support.mjs' \
        --test-coverage-lines="$BRAND_COV_MIN" --test-coverage-branches="$BRAND_COV_MIN" --test-coverage-functions="$BRAND_COV_MIN" 'dozo/brand/*.test.mjs' 2>&1); rc=$?
      report=$(printf '%s\n' "$out" | sed -n '/start of coverage report/,/end of coverage report/p')
      low=$(printf '%s\n' "$report" | coverage_misses "$BRAND_COV_MIN")
      missing=$(printf '%s\n' "$report" | coverage_unlisted "${brand_src[@]}")
      if [ "$rc" -eq 0 ] && [ -z "$low" ] && [ -z "$missing" ]; then echo "[olc] brand unit tests ok, coverage >= $BRAND_COV_MIN% in every file (${#brand_src[@]} modules)"
      else
        printf '%s\n' "$out"
        [ -z "$low" ] || printf '%s\n' "$low" | sed 's/^/[olc] below floor: /'
        [ -z "$missing" ] || printf '%s\n' "$missing" | sed 's/^/[olc] not in the coverage report (no test imports it): dozo\/brand\//'
        fail "brand unit tests or coverage"
      fi
    else fail "no brand tests under dozo/brand (a check that cannot run is a failure)"; fi
      olc_job_end brandtests) > "$OLC_TMP/brandtests.out" 2>&1 &
    # The e2e helpers that need no browser (the offline model server, route matching, the coverage
    # verdict): Node's own test runner on every dozo/e2e/*.test.mjs, about a second.
    ( FAILS=()
    if [ -f dozo/e2e/model-stub.test.mjs ]; then
      e2e_tests=(dozo/e2e/*.test.mjs)
      if out=$(drun e2e-helper-test --user "$(id -u):$(id -g)" -v "$ROOT:/r:ro" -w /r "$NODE_IMAGE" node --test "${e2e_tests[@]}" 2>&1); then
        echo "[olc] e2e helper tests ok (${#e2e_tests[@]} files)"
      else printf '%s\n' "$out"; fail "e2e helper tests"; fi
    else fail "dozo/e2e/model-stub.test.mjs missing: the e2e model stub is not tested"; fi
      olc_job_end e2ehelpers) > "$OLC_TMP/e2ehelpers.out" 2>&1 &
    # The iOS app's config: upstream's app.json after the brand rules must carry the Dozo ids and
    # nothing of upstream's Expo account, EAS project, update channel or domain. No build, no stage.
    ( FAILS=()
    if [ -f dozo/mobile/check-config.test.mjs ]; then
      if out=$(drun mobile-config-test --user "$(id -u):$(id -g)" -v "$ROOT:/r:ro" -w /r "$NODE_IMAGE" node --test dozo/mobile/check-config.test.mjs dozo/mobile/android/check-manifest.test.mjs dozo/mobile/ios-release.test.mjs 2>&1); then
        echo "[olc] mobile config ok (app.json after the brand rules: Dozo ids, no upstream account, project or update channel; the Android manifest check; the iOS release's App Store steps)"
      else printf '%s\n' "$out"; fail "mobile config (dozo/mobile/check-config.test.mjs)"; fi
    else fail "dozo/mobile/check-config.test.mjs missing: the iOS app's config is not checked"; fi
      olc_job_end mobilecfg) > "$OLC_TMP/mobilecfg.out" 2>&1 &
    # The fork's dependency step (dozo/deps): which lockfiles it accepts, offline with a fake pnpm.
    ( FAILS=()
    if [ -f dozo/deps/apply.test.mjs ]; then
      if out=$(drun deps-test --user "$(id -u):$(id -g)" -v "$ROOT:/r:ro" -w /r "$NODE_IMAGE" node --test dozo/deps/apply.test.mjs 2>&1); then
        echo "[olc] fork dependency step ok (upstream's locked versions kept, new packages listed with their integrity)"
      else printf '%s\n' "$out"; fail "fork dependency step (dozo/deps/apply.test.mjs)"; fi
    else fail "dozo/deps/apply.test.mjs missing: the fork's dependency step is not tested"; fi
      olc_job_end deps) > "$OLC_TMP/deps.out" 2>&1 &
    # The `dozo` command (dozo/cli): offline, against a local HTTP server that stands in for the API.
    ( FAILS=()
    if [ -f dozo/cli/dozo.test.mjs ]; then
      if out=$(drun cli-test --user "$(id -u):$(id -g)" -e HOME=/tmp -v "$ROOT:/r:ro" -w /r "$NODE_IMAGE" node --test dozo/cli/dozo.test.mjs 2>&1); then
        echo "[olc] dozo command ok (dozo/cli/dozo.test.mjs)"
      else printf '%s\n' "$out"; fail "dozo command (dozo/cli/dozo.test.mjs)"; fi
    else fail "dozo/cli/dozo.test.mjs missing: the dozo command is not tested"; fi
      olc_job_end cli) > "$OLC_TMP/cli.out" 2>&1 &
    # What the monthly sync may publish after its agent, and the list it shows (dozo/sync-agent/check.mjs).
    ( FAILS=()
    if [ -f dozo/sync-agent/check.test.mjs ]; then
      if out=$(drun syncagent-test --user "$(id -u):$(id -g)" -v "$ROOT:/r:ro" -w /r "$NODE_IMAGE" node --test dozo/sync-agent/check.test.mjs 2>&1); then
        echo "[olc] sync agent check ok (only fork files are published; every change beyond a pure re-anchor is listed)"
      else printf '%s\n' "$out"; fail "sync agent check (dozo/sync-agent/check.test.mjs)"; fi
    else fail "dozo/sync-agent/check.test.mjs missing: what the sync agent may publish is not tested"; fi
      olc_job_end syncagent) > "$OLC_TMP/syncagent.out" 2>&1 &
    # The verdict on a Vitest report (dozo/docker/test-verdict.mjs, used by the Postgres run and the
    # unit run): a skipped, missing or empty test file turns it red. Offline, about a second. Its own
    # step, listed in OLC_STEPS: a step missing from that list would lose its failure.
    ( FAILS=()
    if [ -f dozo/docker/test-verdict.test.mjs ]; then
      if out=$(drun verdict-test --user "$(id -u):$(id -g)" -v "$ROOT:/r:ro" -w /r "$NODE_IMAGE" node --test dozo/docker/test-verdict.test.mjs 2>&1); then
        echo "[olc] test verdict ok (a skipped, missing or empty Postgres test file fails; unit skips only in files another run covers)"
      else printf '%s\n' "$out"; fail "test verdict (dozo/docker/test-verdict.test.mjs)"; fi
    else fail "dozo/docker/test-verdict.test.mjs missing: the skip gate is not tested"; fi
      olc_job_end verdict) > "$OLC_TMP/verdict.out" 2>&1 &
    # An upstream migration that changes what owns a thread runs before the fork's and can break a
    # bot's extra chats: the guard holds the sync until it is read (dozo/SYNC.md).
    ( FAILS=()
    if [ -f dozo/db/threads-owner-guard.test.mjs ]; then
      if out=$(drun threads-owner --user "$(id -u):$(id -g)" -v "$ROOT:/r:ro" -w /r "$NODE_IMAGE" sh -c 'node --test dozo/db/threads-owner-guard.test.mjs dozo/db/thread-bot-guard.test.mjs >/tmp/t.log 2>&1 || { cat /tmp/t.log; exit 1; }; node dozo/db/threads-owner-guard.mjs --root /r && node dozo/db/thread-bot-guard.mjs --root=/r' 2>&1); then
        printf '%s\n' "$out" | sed 's/^/[olc] /'
      else printf '%s\n' "$out"; fail "threads owner or thread bot guard (dozo/db/*-guard.mjs)"; fi
    else fail "dozo/db/threads-owner-guard.test.mjs missing: upstream changes to thread owners are not checked"; fi
      olc_job_end threadsowner) > "$OLC_TMP/threadsowner.out" 2>&1 &
    # The server bundle's licence notices and runtime copies (dozo/server-bundle): which licences
    # pass, what the notices hold, and that no manifest points at a runtime it does not carry.
    # Offline: a local HTTP server stands in for the downloads.
    ( FAILS=()
    if [ -f dozo/server-bundle/notices.test.mjs ] && [ -f dozo/server-bundle/runtimes.test.mjs ]; then
      if out=$(drun server-bundle-test --user "$(id -u):$(id -g)" -v "$ROOT:/r:ro" -w /r "$NODE_IMAGE" node --test dozo/server-bundle/notices.test.mjs dozo/server-bundle/runtimes.test.mjs 2>&1); then
        echo "[olc] server bundle notices and runtimes ok (licence policy, notices, runtime copies)"
      else printf '%s\n' "$out"; fail "server bundle notices or runtimes (dozo/server-bundle/*.test.mjs)"; fi
    else fail "dozo/server-bundle/notices.test.mjs or runtimes.test.mjs missing: the bundle's notices are not tested"; fi
      olc_job_end bundle) > "$OLC_TMP/bundle.out" 2>&1 &
    # Every anchored rule's file and anchor, and every `requires` file, against the repository's own
    # tree: a dry run (--check) that writes nothing, so a rule broken by an upstream change or a
    # renamed wrapper fails here and not only at `make qa`. --strict: the committed tree is
    # unbranded, so no rule can already be applied (that would be drift hidden by a short replace).
    ( FAILS=()
    if [ -f dozo/brand/apply.mjs ]; then
      if out=$(drun brand-rules --user "$(id -u):$(id -g)" -v "$ROOT:/r:ro" -w /r "$NODE_IMAGE" node dozo/brand/apply.mjs --check --allow-git --strict --root /r 2>&1); then
        echo "[olc] brand rules match the tree: $(printf '%s\n' "$out" | grep '^hooks:')"
      else printf '%s\n' "$out"; fail "brand rules do not match the tree (apply.mjs --check)"; fi
    else fail "dozo/brand/apply.mjs missing: brand rules not checked"; fi
      olc_job_end rules) > "$OLC_TMP/rules.out" 2>&1 &
    # The leak gate of the brand step, brought forward: the working tree's apps, packages, infra and
    # scripts (where the rules on the server bundle's scripts apply; tracked and untracked, not
    # ignored) are branded in a scratch copy inside one container and
    # scanned, so the old name left in anything users see (a screen, an e-mail template, a locale
    # catalogue, a prompt) fails here and not only at `make qa`. About 9 seconds. The same copy
    # then holds the fork's translations to their sources (catalog-translations.mjs) and every language catalog to the same message ids (catalog-parity.mjs).
    # shellcheck disable=SC2030 # each step runs in its own subshell; its failures travel back in a file (see olc_job_end)
    ( FAILS=()
    if [ -f dozo/brand/check.mjs ]; then
      if out=$(git ls-files -z --cached --others --exclude-standard -- apps packages infra scripts \
        | drun brand-leak -i --user "$(id -u):$(id -g)" -v "$ROOT:/r:ro" -w /r "$NODE_IMAGE" sh -c 'set -e
            mkdir -p /tmp/w; tar --null --ignore-failed-read -T - -cf - | tar -C /tmp/w -xf -
            node dozo/brand/apply.mjs --root /tmp/w --strict > /dev/null
            node dozo/brand/check.mjs --root /tmp/w
            node dozo/brand/catalog-translations.mjs --root /tmp/w
            node dozo/brand/catalog-parity.mjs --root /tmp/w' 2>&1); then
        for verdict in "leak gate" "TRANSLATIONS:" "CATALOGS:"; do
          echo "[olc] $(printf '%s\n' "$out" | grep -F "$verdict" | tail -1) (branded copy of the working tree)"
        done
      else printf '%s\n' "$out" | tail -60; fail "leak gate, translations or catalog parity: the old brand is user-visible in the branded tree (dozo/brand/check.mjs), a fork translation breaks a placeholder or an ICU branch (dozo/brand/catalog-translations.mjs), or a message id is missing from a language catalog (dozo/brand/catalog-parity.mjs)"; fi
    else fail "dozo/brand/check.mjs missing: the leak gate cannot run"; fi
      olc_job_end leak) > "$OLC_TMP/leak.out" 2>&1 &
  else OLC_UNSTARTED_OK=1   # node_image has already failed
  fi
  local files forkfiles bad base upwf
  files=$(find dozo \( -path dozo/.stage -o -path dozo/desktop/.toolchain -o -path dozo/desktop/target -o -path dozo/mobile/.toolchain -o -path dozo/mobile/.build \) -prune -o -type f -print | wc -l | tr -d ' ')
  forkfiles=$(git ls-files --cached --others --exclude-standard -- apps packages infra | grep -c '/dozo-[^/]*$' || true)
  upwf=$(find .github/workflows -maxdepth 1 -type f \( -name '*.yml' -o -name '*.yaml' \) ! -name 'dozo-*' 2>/dev/null | wc -l | tr -d ' ')
  echo "[olc] rules: dozo files=$files, dozo-* fork files inside upstream dirs=$forkfiles, upstream workflows=$upwf"
  # Upstream's workflows arrive enabled after a sync (dozo/SYNC.md): an unreviewed one fails here.
  if [ ! -f "$WORKFLOW_LIST" ]; then fail "$WORKFLOW_LIST missing: upstream workflows cannot be checked"
  elif bad=$(upstream_workflows_unlisted "$WORKFLOW_LIST" .github/workflows) && [ -z "$bad" ]; then
    echo "[olc] upstream workflows: all $upwf listed in $WORKFLOW_LIST"
  else printf '%s\n' "$bad" | sed "s|^|[olc] upstream workflow not in $WORKFLOW_LIST: |"
    fail "upstream workflows not reviewed: $(printf '%s\n' "$bad" | tr '\n' ' ' | sed 's/ $//')"; fi
  # Compared with the merge base, not the tip of $UP_REF: after an aborted sync or a daily sync on
  # origin the ref is ahead, and everything upstream changed since would look like our edit. A check
  # that cannot run fails: without the ref, nothing says what upstream's files are.
  local pick=0 UP_REF
  UP_REF=$(pick_upstream_ref) || pick=$?
  if [ "$pick" = 2 ]; then fail "$UP_LOCAL and $UP_REMOTE have diverged: the pristine branch is only fast-forwarded, find out why before trusting the upstream-edit check"
  elif [ "$pick" = 0 ]; then
    if base=$(git merge-base HEAD "$UP_REF" 2>/dev/null) && [ -n "$base" ]; then
      if ! bad=$(upstream_edits "$base"); then fail "upstream-edit check: git diff against the merge base failed"
      elif [ -z "$bad" ]; then echo "[olc] upstream files edited outside the allowed set ($README_FILE notice block, ${#OWNED_FILES[@]} issue forms, merge base with $UP_REF): 0"
      else printf '%s\n' "$bad" | sed "s/^/[olc] upstream file differs from the merge base with $UP_REF: /"; fail "upstream files edited: $(printf '%s\n' "$bad" | grep -c .)"; fi
    else fail "no merge base between HEAD and $UP_REF: the upstream-edit check cannot run"; fi
  elif [ -n "$UP_OVERRIDE" ]; then fail "DOZO_UPSTREAM_REF=$UP_OVERRIDE is not a commit: the upstream-edit check cannot run"
  else fail "$UP_LOCAL ref missing: the upstream-edit check cannot run. Create it: git fetch upstream main && git branch $UP_LOCAL upstream/main"; fi
  bad=$(owned_naming_upstream)
  [ -z "$bad" ] || { printf '%s\n' "$bad" | sed 's/^/[olc] owned issue form names upstream: /'; fail "owned issue forms name upstream: $(printf '%s\n' "$bad" | grep -c .)"; }
  # The legal pages write what only the owner can supply as [[NAME]] (dozo/LAUNCH-CHECKLIST.md,
  # Privacy policy and terms pages). A page that still carries one must not merge or be published.
  bad=$(grep -rno '\[\[[^]<]*\]*' dozo/landing --include='*.html' | sort -u || true)
  if ! ls dozo/landing/*.html >/dev/null 2>&1; then fail "landing placeholders: no page under dozo/landing, the check cannot run"
  elif [ -z "$bad" ]; then echo "[olc] landing pages: no unfilled [[PLACEHOLDER]]"
  else printf '%s\n' "$bad" | sed 's/^/[olc] unfilled placeholder: /' | head -20
    fail "landing placeholders: $(printf '%s\n' "$bad" | cut -d: -f3 | sort -u | tr '\n' ' ' | sed 's/ $//')"; fi
  # Its own signal test needs the gate's own process, so it runs here, while the steps above run.
  selftest
  olc_collect
}

# Pure shell logic that needs no Docker: wait_gone and the coverage parsers, against fixtures of a Vitest table and
# of Node's test-runner table (a tree: directory rows, indented names, empty number fields). Each
# case pins one way the parser could go wrong; see the comments. The stage overlay, the dc env
# cleaning and the lock owner's start time are in build.test.sh (a scratch git repository). Not covered: the unit volume sync, the compose steps and
# with_timeout (they need a Docker daemon).
selftest() {
  local got ok=1 vitest node edge
  # Here-strings, not heredocs inside $( ): bash 3.2 mis-parses a ")" there.
  vitest=$' File      | % Stmts | % Branch | % Funcs | % Lines | Uncovered Line #s\n All files |   96.00 |    92.00 |     100 |     100 |\n ok.ts     |     100 |      100 |     100 |     100 | 12-30\n low.ts    |     100 |    80.50 |     100 |     100 |\nERROR: Coverage for lines (85%) does not meet global threshold (90%)'
  expect_misses "vitest table" 90 "$vitest" $' low.ts    |     100 |    80.50 |     100 |     100 |\nERROR: Coverage for lines (85%) does not meet global threshold (90%)' || ok=0
  # Node's table: v2.mjs has a digit in its name (the name field is never compared); dir rows are
  # empty; fine.mjs lists uncovered lines "1-2" in the last field (never compared); edge.mjs sits
  # exactly on the floor (not a miss); lib.mjs is just under it; two.mjs has two low columns (one
  # row printed once); only.mjs has only the first column low; short.mjs has no uncovered column.
  node=$'ℹ file        | line % | branch % | funcs % | uncovered lines\nℹ ------------------------------\nℹ dozo        |        |          |         | \nℹ  brand      |        |          |         | \nℹ   v2.mjs    | 100.00 |   100.00 |  100.00 | \nℹ   fine.mjs  | 100.00 |   100.00 |  100.00 | 1-2\nℹ   edge.mjs  | 100.00 |    97.00 |  100.00 | \nℹ   lib.mjs   | 100.00 |    96.99 |  100.00 | 3-4\nℹ   two.mjs   |  80.00 |    70.00 |  100.00 | \nℹ   only.mjs  |  50.00 |   100.00 |  100.00 | \nℹ   short.mjs |  50.00 |   100.00 |  100.00\nℹ all files   | 100.00 |    98.89 |  100.00 | '
  expect_misses "node table" 97 "$node" $'ℹ   lib.mjs   | 100.00 |    96.99 |  100.00 | 3-4\nℹ   two.mjs   |  80.00 |    70.00 |  100.00 | \nℹ   only.mjs  |  50.00 |   100.00 |  100.00 | \nℹ   short.mjs |  50.00 |   100.00 |  100.00' || ok=0
  # Each of the tool's own messages is printed on its own; a log line with a few pipes is not a row.
  expect_misses "source frames" 90 '106 |   if (!i18n.locale || !label || hidden) return;' "" || ok=0
  expect_misses "threshold messages" 90 $'a does not meet it\nb threshold missed\nnote | 5 | x\nplain line' $'a does not meet it\nb threshold missed' || ok=0
  edge=$'x.mjs | 89.99 | 100 | 100 | '
  expect_misses "just under the floor" 90 "$edge" "$edge" || ok=0
  expect_misses "exactly the floor" 90 $'x.mjs | 90.00 | 100 | 100 | ' "" || ok=0
  # Files a test never imports are absent from the table: names listed, a substring is not a listing.
  # d.mjs has a row with empty number fields only (a directory-style row): that is not a listing.
  got=$(coverage_unlisted a.mjs b.mjs c.mjs d.mjs <<< $'ℹ dozo | | | | \nℹ  brand | | | | \nℹ   a.mjs | 100.00 | 100.00 | 100.00 | \nℹ   xb.mjs | 100.00 | 100.00 | 100.00 | \nℹ   c.mjs | 100.00 | 100.00 | 100.00 | 4\nℹ   d.mjs | | | | ')
  [ "$got" = $'b.mjs\nd.mjs' ] || { ok=0; echo "[olc] coverage_unlisted: got '$got', want 'b.mjs, d.mjs'"; }
  # wait_gone keeps the child's own status. An instant failure already reaped before the first wait
  # (the old loop tested `kill -0` first and reported 0); a code above 128; a trapped signal that cuts
  # the first wait short while the child still runs; a success.
  local self=${BASHPID:-$$}; trap ':' USR1
  ( sleep 0.1; kill -USR1 "$self" ) &
  check_wait "interrupted wait" 4 0 'sleep 0.4; exit 4' || ok=0
  trap - USR1
  check_wait "instant failure, reaped before the wait" 3 0.2 'exit 3' || ok=0
  check_wait "status above 128" 130 0.2 'exit 130' || ok=0
  check_wait "success" 0 0.2 'exit 0' || ok=0
  # timed_out: TERM was enough (124), KILL after the limit (137), the step's own kill before it, a plain failure.
  if ! { timed_out 124 5 600 && timed_out 137 600 600 && timed_out 137 610 600 \
    && ! timed_out 137 599 600 && ! timed_out 2 700 600 && ! timed_out 0 700 600; }; then
    ok=0; echo "[olc] selftest timed_out: wrong verdict"
  fi
  selftest_owned || ok=0
  selftest_upstream_ref || ok=0
  # Unlisted upstream workflows: a listed one, dozo-* and a neighbour by prefix are not reported.
  local wf; wf=$(mktemp -d "${TMPDIR:-/tmp}/dozo-wftest-XXXXXX") || return 1
  printf '# comment\na.yml\n' > "$wf/list"
  touch "$wf/a.yml" "$wf/a.yml.yml" "$wf/b.yaml" "$wf/dozo-x.yml" "$wf/notes.md"
  got=$(upstream_workflows_unlisted "$wf/list" "$wf"); rm -rf "$wf"
  [ "$got" = $'a.yml.yml\nb.yaml' ] || { ok=0; echo "[olc] selftest upstream_workflows_unlisted: got '$got', want 'a.yml.yml, b.yaml'"; }
  # The shell logic of build.sh and lock.sh (stage overlay, dc env, lock owner), in a scratch repo.
  out=$(bash "$ROOT/dozo/docker/build.test.sh" 2>&1) || { ok=0; printf '%s\n' "$out"; }
  if [ "$ok" = 1 ]; then echo "[olc] selftest: coverage parsers, wait_gone, timed_out, owned issue forms, upstream ref choice, workflow list and build.test.sh ok"
  else fail "selftest (coverage parsers, wait_gone, timed_out, owned issue forms, upstream ref choice, workflow list or build.test.sh)"; fi
}
# The allowed set of the upstream-edit check, in a scratch repository. For every owned file: a
# changed one is not listed; a deleted one and one that names upstream are; a file whose name only
# starts with it and one of the same name elsewhere are listed. So are another issue form and the
# README outside its block, as before.
selftest_owned() (
  tmp=$(mktemp -d "${TMPDIR:-/tmp}/dozo-gatetest-XXXXXX") || exit 1
  trap 'rm -rf "$tmp"' EXIT
  cd "$tmp" || exit 1
  g() { git -c user.name=t -c user.email=t@example.invalid -c core.autocrlf=false "$@"; }
  want() { # name expected-output; restores the tree afterwards
    local got; got=$(upstream_edits "$base") || { echo "[olc] selftest owned $1: upstream_edits failed"; rc=1; }
    [ "$got" = "$2" ] || { echo "[olc] selftest owned $1: got '$got', want '$2'"; rc=1; }
    g checkout -q -- .
  }
  rc=0
  for f in README.md .github/ISSUE_TEMPLATE/other.yml "${OWNED_FILES[@]}"; do
    for n in "$f" "$f.bak" "sub/$f"; do mkdir -p "$(dirname "$n")"; echo "upstream" > "$n"; done
  done
  g init -q && g add -A && g commit -qm base || exit 1
  base=$(g rev-parse HEAD)
  want "untouched tree" ""
  for f in "${OWNED_FILES[@]}"; do
    echo ours > "$f"
    [ -z "$(owned_naming_upstream)" ] || { echo "[olc] selftest owned: $f without the name was reported"; rc=1; }
    want "changed $f" ""
    echo "see ${UPSTREAM_NAME}.example" > "$f"
    [ "$(owned_naming_upstream)" = "$f" ] || { echo "[olc] selftest owned: $f naming upstream was not reported"; rc=1; }
    rm "$f"; want "deleted $f" "$f (owned issue form deleted or retyped)"
    echo ours > "$f.bak"; echo ours > "sub/$f"
    want "neighbours of $f" "$f.bak"$'\n'"sub/$f"
  done
  echo ours > .github/ISSUE_TEMPLATE/other.yml; echo ours >> README.md
  want "files outside the set" $'.github/ISSUE_TEMPLATE/other.yml\nREADME.md (outside the fork-notice block)'
  exit "$rc"
)
# Which ref the upstream-edit check compares with, in a scratch repository: the remote-tracking
# branch when the local one is behind or alone, the local one when ahead, a failure when they
# diverged, a missing one is a failure, and an override wins.
selftest_upstream_ref() (
  tmp=$(mktemp -d "${TMPDIR:-/tmp}/dozo-reftest-XXXXXX") || exit 1
  trap 'rm -rf "$tmp"' EXIT
  cd "$tmp" || exit 1
  g() { git -c user.name=t -c user.email=t@example.invalid "$@"; }
  rc=0
  want() { # name override want-ref want-status
    local got st=0; got=$(UP_OVERRIDE="$2" pick_upstream_ref) || st=$?
    { [ "$got" = "$3" ] && [ "$st" = "$4" ]; } || { echo "[olc] selftest upstream ref $1: got '$got' ($st), want '$3' ($4)"; rc=1; }
  }
  g init -q && g commit -q --allow-empty -m a && g commit -q --allow-empty -m b || exit 1
  a=$(g rev-parse HEAD~1); b=$(g rev-parse HEAD)
  want "none" "" "" 1
  g update-ref refs/heads/upstream-main "$a"
  want "local only" "" upstream-main 0
  g update-ref refs/remotes/origin/upstream-main "$b"
  want "local behind origin" "" origin/upstream-main 0
  g update-ref refs/remotes/origin/upstream-main "$a"
  g update-ref refs/heads/upstream-main "$b"
  want "local ahead of origin" "" upstream-main 0
  g update-ref refs/heads/upstream-main "$a"
  g checkout -q -b side "$a" && g commit -q --allow-empty -m c || exit 1
  g update-ref refs/heads/upstream-main "$(g rev-parse HEAD)"
  g update-ref refs/remotes/origin/upstream-main "$b"
  want "diverged" "" "" 2
  want "override wins" "$a" "$a" 0
  exit "$rc"
)
expect_misses() { # name min fixture want
  local got; got=$(coverage_misses "$2" <<< "$3")
  [ "$got" = "$4" ] && return 0
  echo "[olc] selftest $1: got:"; printf '%s\n' "$got" | sed 's/^/[olc]   /'; return 1
}

check_wait() { # name want delay body: run body in the background, wait_gone it after delay seconds
  local p; ( eval "$4" ) & p=$!
  sleep "$3"; wait_gone "$p"
  [ "$WAIT_RC" = "$2" ] && return 0
  echo "[olc] selftest wait_gone $1: got $WAIT_RC, want $2"; return 1
}

# Prints the ref the upstream-edit check uses; no network. Returns 1 when none exists, 2 when the
# local and the remote-tracking branch diverged. The remote one is shown as origin/upstream-main.
pick_upstream_ref() {
  local has_local=0 has_remote=0
  if [ -n "$UP_OVERRIDE" ]; then
    git rev-parse --verify -q "$UP_OVERRIDE^{commit}" >/dev/null || return 1
    echo "$UP_OVERRIDE"; return 0
  fi
  git rev-parse --verify -q "refs/heads/$UP_LOCAL^{commit}" >/dev/null && has_local=1
  git rev-parse --verify -q "refs/remotes/$UP_REMOTE^{commit}" >/dev/null && has_remote=1
  if [ "$has_local$has_remote" = 00 ]; then return 1
  elif [ "$has_remote" = 0 ]; then echo "$UP_LOCAL"
  elif [ "$has_local" = 0 ]; then echo "$UP_REMOTE"
  elif git merge-base --is-ancestor "refs/heads/$UP_LOCAL" "refs/remotes/$UP_REMOTE"; then echo "$UP_REMOTE"
  elif git merge-base --is-ancestor "refs/remotes/$UP_REMOTE" "refs/heads/$UP_LOCAL"; then echo "$UP_LOCAL"
  else return 2; fi
}

# Fork tests on the branded staged tree, in a container; nothing is written to the host.
# Cost: a cold run installs everything (~40 s) and adds the coverage provider (~35 s). The volume
# dozo-qa-deps keeps the pnpm store, the corepack download and the installed node_modules, so an
# unchanged lockfile skips all of it. One fixed volume: the in-volume marker below notices a changed
# lockfile and reinstalls into it, so old lockfiles never pile up as one full node_modules each. It runs as root because it writes only
# to that volume; the staged tree is mounted read-only.
unit_tests() {
  local src="${DOZO_UNIT_SRC:-$STAGE/src}" tests n want vol out
  # Docker reads a relative -v source as a named volume: make it absolute, as STAGE is.
  case "$src" in /*) ;; *) src="$PWD0/${src#./}" ;; esac
  [ -d "$src/apps" ] || { fail "unit: no staged tree, run dozo/docker/build.sh stage and brand first"; return 1; }
  # A stage swap cut short leaves a partial tree and no completion marker (build.sh writes it last).
  [ -n "${DOZO_UNIT_SRC:-}" ] || [ -f "$STAGE/stage.complete" ] || { fail "unit: the staged tree is incomplete (no $STAGE/stage.complete); run dozo/docker/build.sh stage again"; return 1; }
  tests=$(cd "$src" && find apps packages infra \( -name node_modules -prune \) -o -type f \( -name 'dozo-*.test.ts' -o -name 'dozo-*.test.tsx' \) -print | sort)
  n=$(printf '%s' "$tests" | grep -c . || true)
  want=$(git ls-tree -r --name-only "${DOZO_STAGE_REF:-HEAD}" -- apps packages infra | grep -Ec '/dozo-[^/]*\.test\.tsx?$' || true)
  echo "[unit] fork test files found: $n (the committed tree has $want)"
  if [ "$want" -lt 1 ]; then fail "unit: the committed tree has no fork test files"; return 1; fi
  if [ "$n" -lt "$want" ]; then fail "unit: $n fork test files, the committed tree has $want (a deleted test is a failure; commit the deletion if it is meant)"; return 1; fi
  node_image || return 1
  vol=dozo-qa-deps
  out=$(mktemp "${TMPDIR:-/tmp}/dozo-unit-XXXXXX"); UNIT_OUT=$out  # removed by the EXIT trap if interrupted
  # The coverage provider is not a project dependency: it is added inside the container only, at
  # the version of the staged tree's vitest, so the working tree's package.json is never touched.
  # In the background and waited for, so a TERM to this script is handled at once (a foreground
  # pipeline would hold the trap until the run ends) and removes the named container.
  # The quoted script is expanded by the container's shell, not this one (SC2016).
  # shellcheck disable=SC2086,SC2016
  ( drun unit -v "$src:/src:ro" -v "$ROOT:/guard:ro" -v "$ROOT/dozo/docker/test-verdict.mjs:/verdict.mjs:ro" -v "$vol:/cache" -e CI=1 -e WORK="$(unit_tree_dir "$src")" -e TREE_OWNER="$src" -e COREPACK_HOME=/cache/corepack \
    -e COREPACK_ENABLE_DOWNLOAD_PROMPT=0 -e DOZO_COVERAGE_MIN="$COV_MIN" "$NODE_IMAGE" sh -c 'set -e
      mkdir -p "$WORK" /cache/store; cd "$WORK"
      # Whose tree this is, beside it and not inside it (the sync below removes what the stage lacks):
      # dozo/docker/unit-trees.sh reads it to tell a tree of a gone checkout from a live one.
      printf "%s\n" "$TREE_OWNER" > "$WORK.owner"
      want=$(sha256sum /src/pnpm-lock.yaml | cut -d" " -f1)
      # Sync incrementally (no rsync in the image): a manifest of path, size and mtime in seconds per
      # file on both sides. Files only in the volume go; files new or different in the stage are
      # copied (tar keeps the mtime); the rest is left alone. Every node_modules and data/ are kept.
      export LC_ALL=C
      manifest() { (cd "$1" && find . -name node_modules -prune -o -path ./data -prune -o \( -type f -o -type l \) -printf "%p\t%s\t%Ts\0" | sort -z); }
      manifest /src > /tmp/src.m; manifest "$WORK" > /tmp/vol.m
      cut -z -f1 /tmp/src.m > /tmp/src.p; cut -z -f1 /tmp/vol.m > /tmp/vol.p
      comm -z -13 /tmp/src.p /tmp/vol.p | xargs -0 -r rm -f
      comm -z -23 /tmp/src.m /tmp/vol.m | cut -z -f1 > /tmp/changed
      if [ -s /tmp/changed ]; then tar -C /src --null -T /tmp/changed -cf - | tar -C "$WORK" -xf -; fi
      echo "[unit] sync: $(tr -cd "\0" < /tmp/changed | wc -c) file(s) copied, $(comm -z -13 /tmp/src.p /tmp/vol.p | tr -cd "\0" | wc -c) removed"
      corepack enable
      if [ "$(cat node_modules/.dozo-deps 2>/dev/null)" != "$want" ]; then
        echo "[unit] deps: cold cache or lockfile changed, installing"
        rm -f node_modules/.dozo-deps
        pnpm install --frozen-lockfile --store-dir /cache/store --loglevel=warn
        v=$(node -p "require(\"./node_modules/vitest/package.json\").version")
        pnpm add -Dw "@vitest/coverage-v8@$v" --store-dir /cache/store --loglevel=warn
        echo "$want" > node_modules/.dozo-deps
      else echo "[unit] deps: cached"; fi
      # The database client is generated, not committed: an api test that reaches @rakazo/db cannot
      # load without it. The sync above removes the files of the last one and leaves its directories,
      # which the generator refuses, so it starts from nothing each time (about 3 seconds).
      rm -rf packages/db/src/generated
      pnpm --filter @rakazo/db generate > /tmp/generate.log 2>&1 || { cat /tmp/generate.log; exit 1; }
      # The branded tree is never type-checked otherwise: the images are bundled, not checked, and
      # upstream'"'"'s own check runs on the unbranded tree only. It covers the apps and the
      # packages the fork changes; a type error there fails the step before the tests run. Each is
      # timed in the log.
      bad=""
      for d in apps/api packages/adapters apps/web apps/mobile packages/core packages/contracts packages/db packages/chat-ui packages/ui-web; do
        t0=$(date +%s)
        if (cd "$d" && pnpm exec tsc --noEmit -p tsconfig.json); then echo "[unit] types of $d ok ($(( $(date +%s) - t0 ))s)"
        else echo "[unit] type errors in $d"; bad="$bad $d"; fi
      done
      # Every directory is checked before the step fails, so one run shows all the type errors.
      [ -z "$bad" ] || { echo "[unit] type errors in:$bad"; exit 1; }
      # Long-lived mutable state in the fork server code, the relay worker and what the brand rules
      # add to upstream files must be read for its key scope before it merges (one person data must
      # never reach another). It reads the unbranded working tree mounted at /guard: its reviewed
      # rows and the anchored rules are in upstream words. It parses with the TypeScript 6 this
      # lockfile installs for apps/www (the root TypeScript 7 has no JS parser). A missing guard,
      # test, list or parser is a failure, never a skip; nothing is fetched.
      g=/guard/dozo/db; ts=$WORK/apps/www/node_modules/typescript
      for f in module-state-guard.mjs module-state-guard.test.mjs module-state-reviewed.tsv; do
        [ -f "$g/$f" ] || { echo "[unit] module state guard FAILED: dozo/db/$f is missing, so server state is not checked"; exit 2; }
      done
      [ -f "$ts/lib/typescript.js" ] || { echo "[unit] module state guard FAILED: no typescript in the installed tree (apps/www)"; exit 2; }
      export DOZO_TYPESCRIPT=$ts
      node --test "$g/module-state-guard.test.mjs" > /tmp/guard.log 2>&1 || { cat /tmp/guard.log; echo "[unit] module state guard FAILED: its tests"; exit 2; }
      node "$g/module-state-guard.mjs" --root=/guard > /tmp/guard.log 2>&1 || { cat /tmp/guard.log; exit 2; }
      sed "s/^/[unit] /" /tmp/guard.log
      m=${DOZO_COVERAGE_MIN:-90}
      rc=0
      pnpm exec vitest run "$@" --reporter=default --reporter=json --outputFile.json=/tmp/unit.json --coverage --coverage.reporter=text \
        --coverage.include="apps/**/dozo-*.ts" --coverage.include="apps/**/dozo-*.tsx" \
        --coverage.include="packages/**/dozo-*.ts" --coverage.include="packages/**/dozo-*.tsx" \
        --coverage.include="infra/**/dozo-*.ts" \
        --coverage.exclude="**/*.test.*" --coverage.exclude="**/*.test-support.*" --coverage.thresholds.perFile \
        --coverage.thresholds.lines="$m" --coverage.thresholds.branches="$m" --coverage.thresholds.functions="$m" || rc=$?
      # No database here: a skipped test is expected only in the Postgres files (their own run covers them).
      node /verdict.mjs unit /tmp/unit.json || rc=2
      exit $rc' \
    _ $tests 2>&1 | tee "$out"; exit "${PIPESTATUS[0]}" ) &
  wait_gone $!
  if [ "$WAIT_RC" -eq 0 ]; then echo "[unit] fork tests ok, per-file coverage >= $COV_MIN%"; rm -f "$out"
  else coverage_misses "$COV_MIN" < "$out" | sed 's/^/[unit] below floor: /'; rm -f "$out"; fail "unit: types, module state guard, fork tests or coverage"; return 1; fi
}

# Upstream's repository checks (`pnpm checks`: scripts/checks/*.test.mjs) on the branded staged
# tree, where the fork's dozo-* files and the brand rules' output both are. The checks list files
# with `git ls-files`, so the tree is copied (without node_modules) into a throwaway repository with
# every file added and nothing committed. The Node image has no git, so the step runs in an image of
# its own: the Node image plus git and the few npm packages the checks load (yaml, Lingui, the icon package of the Exact token check, jscpd for the duplicate scan; the tree is not installed), built once (the only part that needs the network, retried) and
# kept under a tag of what it is made of, so the run itself needs no network. It is in qa and CI,
# not in olc.
CHECKS_RECIPE="RUN apt-get -o Acquire::Retries=5 update -qq && apt-get -o Acquire::Retries=5 install -y -qq --no-install-recommends git && rm -rf /var/lib/apt/lists/*
RUN npm install --prefix /deps --no-audit --no-fund --loglevel=error yaml@2.9.1 @lingui/cli@6.13.0 @lingui/conf@6.13.0 @lingui/format-po@6.13.0 @lingui/vite-plugin@6.13.0 vite@8.4.4 lucide-react@1.70.0 jscpd@5.4.4 tla-ts@0.0.24"
CHECKS_IMAGE="dozo-checks:$(printf '%s\n%s' "$NODE_IMAGE" "$CHECKS_RECIPE" | cksum | cut -d" " -f1)"
checks_image() {
  docker image inspect "$CHECKS_IMAGE" >/dev/null 2>&1 && return 0
  local try
  for try in 1 2 3; do
    printf 'FROM %s\n%s\n' "$NODE_IMAGE" "$CHECKS_RECIPE" | docker build -q -t "$CHECKS_IMAGE" - >/dev/null && return 0
    [ "$try" = 3 ] || sleep "${DOZO_CHECKS_RETRY_PAUSE:-5}"
  done
  fail "checks: cannot build $CHECKS_IMAGE ($NODE_IMAGE with git; needs the network once)"; return 1
}
repo_checks() {
  local src="$STAGE/src"
  [ -d "$src/scripts/checks" ] || { fail "checks: no staged tree with scripts/checks, run dozo/docker/build.sh stage and brand first"; return 1; }
  [ -f "$STAGE/stage.complete" ] || { fail "checks: the staged tree is incomplete (no $STAGE/stage.complete); run dozo/docker/build.sh stage again"; return 1; }
  node_image || return 1
  checks_image || return 1
  # The files of the pristine upstream tree tell the Turkish check whose entry is whose; without the
  # ref the list is empty and every entry counts as the fork's.
  local up_ref up_files="$STAGE/upstream-files.txt"
  up_ref=$(cd "$ROOT" && pick_upstream_ref) || up_ref=""
  if [ -n "$up_ref" ]; then git -C "$ROOT" ls-tree -r --name-only "$up_ref" > "$up_files"; else : > "$up_files"; fi
  # shellcheck disable=SC2016
  if drun checks -v "$src:/src:ro" -v "$ROOT/dozo/brand:/brand:ro" -v "$up_files:/up-files:ro" "$CHECKS_IMAGE" sh -c 'set -e
      mkdir /w; tar -C /src --exclude=./node_modules --exclude="*/node_modules" -cf - . | tar -C /w -xf -
      git config --global --add safe.directory /w  # the copy is owned by the host user, git runs as root
      cd /w; git init -q; git add -A
      # The generic artifacts ignore rule also matches these tracked database sources.
      git add -f -- packages/db/src/artifacts
      ln -s /deps/node_modules /w/node_modules  # after git add: the checks that load yaml, Lingui, the Exact token script and the formal models need them, nothing else does
      mkdir -p /deps/node_modules/@rakazo; ln -s /w/packages/ui-tokens /deps/node_modules/@rakazo/ui-tokens  # the Exact token check imports the workspace package
      node --test scripts/checks/*.test.mjs > /tmp/checks.log 2>&1 && rc=0 || rc=$?
      [ "$rc" -eq 0 ] || cat /tmp/checks.log
      echo "[checks] $(grep -E "^ℹ (tests|pass|fail) " /tmp/checks.log | paste -sd " ")"
      # Extraction writes every string the code holds into the Turkish catalog; none the fork added may
      # still be English, and upstream'"'"'s are listed as pending.
      if /deps/node_modules/.bin/lingui extract > /tmp/extract.log 2>&1; then
        list=""; [ -s /up-files ] && list="--upstream-files /up-files"
        node /brand/catalog-turkish.mjs --root /w $list || rc=2
      else cat /tmp/extract.log; echo "TURKISH: FAIL (lingui extract failed)"; rc=2; fi
      # The web build compiles every catalog; a translation that does not compile (bad ICU) would
      # break its screen, so compile all 16 here the way the build does. --strict fails on any error.
      if /deps/node_modules/.bin/lingui compile --strict > /tmp/compile.log 2>&1; then echo "COMPILE: PASS (all language catalogs compile)"
      else cat /tmp/compile.log; echo "COMPILE: FAIL (lingui compile --strict)"; rc=2; fi
      exit "$rc"'; then echo "[checks] repository checks ok on the branded tree"
  else fail "checks: repository checks (scripts/checks) on the branded tree"; return 1; fi
}

# The web startup budget (upstream's scripts/checks/bundle-size.mjs and its budgets file) on the
# branded web build inside an image built from the staged tree: by default `dozo-web`, which `build`
# just made; DOZO_BUDGET_IMAGE names another (CI builds just the build-web stage). Both images
# carry the bundle. The check and the budgets come from the same branded stage as the build.
web_budget() {
  local image="${DOZO_BUDGET_IMAGE:-dozo-web}" created
  local checks="$STAGE/src/scripts/checks"
  [ -f "$checks/bundle-size.mjs" ] && [ -f "$checks/bundle-size.budgets.json" ] \
    || { fail "budget: missing staged bundle checks, run stage and brand before building"; return 1; }
  created=$(docker image inspect -f '{{.Created}}' "$image" 2>/dev/null) \
    || { fail "budget: no image $image; run dozo/docker/build.sh build first"; return 1; }
  echo "[budget] $image, built $created"
  if drun budget -v "$ROOT/dozo/docker/web-budget.mjs:/dozo/web-budget.mjs:ro" \
    -v "$checks:/app/scripts/checks:ro" --entrypoint node "$image" /dozo/web-budget.mjs /app; then
    echo "[budget] web startup within its budget"
  else fail "budget: web startup over its budget (scripts/checks/bundle-size.budgets.json) or not measurable"; return 1; fi
}

# --- qa: logged, timed steps ---
# The last full run lasted more than 45 minutes with no log: every step now writes its whole output
# to $LOGS/<step>.log, the terminal gets one start line and one end line per step (plus the last 40
# log lines on failure), and no step can run past its timeout.
TIMEOUT_BIN="${DOZO_TIMEOUT_BIN-$(command -v timeout || command -v gtimeout || true)}"

step_timeout() { # DOZO_TIMEOUT_<STEP> overrides, seconds
  local v d=600
  v="DOZO_TIMEOUT_$(printf '%s' "$1" | tr '[:lower:]' '[:upper:]')"
  case "$1" in build) d=2400 ;; unit) d=900 ;; esac
  echo "${!v:-$d}"
}

kill_tree() { local c; for c in $(pgrep -P "$1" 2>/dev/null); do kill_tree "$c"; done; kill -TERM "$1" 2>/dev/null; return 0; }

# The running step and its watchdog, so a signal can clean both up. They are cleared as soon as the
# step is reaped: a later cleanup must never signal a pid the system has since reused.
WT_PID=""; WT_WD=""
wt_stop() { # idempotent; the watchdog goes first so it cannot fire at a step that is already gone
  # The watchdog dies by our TERM: its "Terminated" job notice is noise, so stderr is dropped here.
  [ -z "$WT_WD" ] || { kill_tree "$WT_WD"; wait_gone "$WT_WD"; } 2>/dev/null
  [ -z "$WT_PID" ] || kill_tree "$WT_PID"
  WT_PID=""; WT_WD=""
}

# Exit 124 on timeout, like timeout(1). Without it (macOS has none) a background watchdog does it.
# The step always runs in the background and is waited for (wait_gone: a second signal during
# cleanup cuts one `wait` short, not the cleanup): a foreground wait would hold a trapped signal until
# the step ends. Without job control the step shares our process group, so "its group"
# is its process tree (kill_tree), never a group kill that would take this script with it.
with_timeout() { # seconds cmd...
  local limit="$1" pid flag rc; shift
  if [ -n "$TIMEOUT_BIN" ]; then
    "$TIMEOUT_BIN" -k 10 "$limit" "$@" & WT_PID=$!
    wait_gone "$WT_PID"; rc=$WAIT_RC; WT_PID=""
    return "$rc"
  fi
  flag=$(mktemp "${TMPDIR:-/tmp}/dozo-timeout-XXXXXX"); rm -f "$flag"
  "$@" & pid=$!; WT_PID=$pid
  ( sleep "$limit"; : > "$flag"; kill_tree "$pid"; sleep 10; kill -KILL "$pid" 2>/dev/null ) & WT_WD=$!
  wait_gone "$pid"; rc=$WAIT_RC; WT_PID=""   # reaped: wt_stop must not signal a pid the system may reuse
  wt_stop
  if [ -e "$flag" ]; then rm -f "$flag"; return 124; fi
  return "$rc"
}

# Set while qa owns a stack it started (never one that was already running).
QA_OWNS_STACK=0
on_signal() { # $1 = exit code (128 + signal number)
  trap ':' INT TERM   # a second signal must not cut the cleanup short; ':' is not inherited by children
  echo "[gate] interrupted"
  local left; left=$(olc_unfinished)
  [ -z "$left" ] || echo "[olc] steps still running: $left(finished: $(olc_times))"
  wt_stop
  if [ "$QA_OWNS_STACK" -eq 1 ]; then
    QA_OWNS_STACK=0
    echo "[qa] taking down the stack qa started"
    with_timeout 300 "$ROOT/dozo/docker/build.sh" down >>"$LOGS/down.log" 2>&1 || echo "[qa] down failed; run: dozo/docker/build.sh down"
  fi
  exit "$1"
}

# True for a step the timeout ended: exit 124 (TERM was enough), or 137 after the limit (timeout -k
# had to KILL a step that ignored TERM). A 137 before the limit is the step's own kill, not a timeout.
timed_out() { # rc elapsed limit
  [ "$1" -eq 124 ] || { [ "$1" -eq 137 ] && [ "$2" -ge "$3" ]; }
}

run_step() { # name cmd...
  local name="$1" log limit s rc el; shift
  log="$LOGS/$name.log"; limit=$(step_timeout "$name"); s=$(now)
  echo "[qa] >> $name (timeout ${limit}s, log ${log#"$ROOT"/})"
  with_timeout "$limit" "$@" >"$log" 2>&1; rc=$?
  el=$(( $(now) - s ))
  if [ "$rc" -eq 0 ]; then echo "[qa] << $name ok ${el}s"; return 0; fi
  if timed_out "$rc" "$el" "$limit"; then echo "[qa] << $name TIMEOUT after ${limit}s (raise DOZO_TIMEOUT_$(printf '%s' "$name" | tr '[:lower:]' '[:upper:]') if it is legitimate)"
  else echo "[qa] << $name FAIL exit $rc ${el}s"; fi
  echo "[qa] last 40 lines of $name:"; tail -n 40 "$log" | sed 's/^/[qa]   /'
  return "$rc"
}

# A stack already running under the project name is left running: a recreate-in-place by `up` is
# fine, but taking down what qa did not start is not. DOZO_STOP_TIMEOUT caps the stop wait of
# up/down: upstream gives the worker a 50 minute grace period, and a qa step that stops it blocks
# for that long unless the worker exits at once.
qa() {
  local t0 st was_up=0 reached_up=0 b="$ROOT/dozo/docker/build.sh"
  # One qa at a time per stage area, held for all steps: the build.sh steps it starts see
  # DOZO_LOCK_OWNER and do not lock again.
  stage_lock "$STAGE" || { echo "QA: FAIL (stage area in use) in 0s"; exit 2; }
  export DOZO_LOCK_OWNER=$$
  t0=$(now); mkdir -p "$LOGS"
  [ -z "$(docker ps -q --filter label=com.docker.compose.project=dozo --filter status=running 2>/dev/null)" ] || was_up=1
  export DOZO_STOP_TIMEOUT="${DOZO_STOP_TIMEOUT:-60}"
  [ "$was_up" -eq 0 ] || echo "[qa] project dozo is already running: qa will not take it down"
  # A subset of the steps, or an unbranded build, is not the full gate: the verdict line says so.
  local all="olc stage brand checks unit build budget up smoke" steps="${DOZO_QA_STEPS:-olc stage brand checks unit build budget up smoke}"
  local listed; read -ra listed <<< "$steps"
  [ "${listed[*]}" = "$all" ] || partial "steps: ${listed[*]}"
  [ "${DOZO_SKIP_BRAND:-}" != 1 ] || partial "brand skipped (DOZO_SKIP_BRAND=1)"
  for st in $steps; do
    if [ "$st" = up ]; then reached_up=1; [ "$was_up" -eq 1 ] || QA_OWNS_STACK=1; fi
    case "$st" in
      olc|checks|unit|budget) run_step "$st" "$SELF" "$st" ;;
      *) run_step "$st" "$b" "$st" ;;
    esac || { fail "$st"; break; }
  done
  if [ "$reached_up" -eq 1 ] && [ "$was_up" -eq 0 ]; then run_step down "$b" down || fail down; QA_OWNS_STACK=0; fi
  QA_SECS=$(( $(now) - t0 ))
}

UNIT_OUT=""
on_exit() { jobs -p | xargs -r kill 2>/dev/null; wt_stop; stage_unlock; rm_run_containers; [ -z "$UNIT_OUT" ] || rm -f "$UNIT_OUT"; }
# Not a gate: no traps, no verdict, no Docker (sync.sh calls it for its fork-health count).
if [ "${1:-}" = upstream-edits ]; then shift; upstream_edits "$@"; exit $?; fi
trap 'on_signal 130' INT; trap 'on_signal 143' TERM; trap on_exit EXIT
case "${1:-}" in
  olc) T0=$(now); olc; V=OLC ;;
  qa) qa; V=QA ;;
  unit) T0=$(now); unit_tests; V=UNIT ;;
  checks) T0=$(now); repo_checks; V=CHECKS ;;
  budget) T0=$(now); web_budget; V=BUDGET ;;
  *) echo "usage: $0 olc|qa|unit|checks|budget|upstream-edits <base-commit> [tree-ish]" >&2; exit 64 ;;
esac
SECS="${QA_SECS:-$(( $(now) - T0 ))}"
# shellcheck disable=SC2031 # the steps' subshells were merged back into FAILS by olc_job_end; this is the top-level array
if [ ${#FAILS[@]} -eq 0 ]; then echo "$V: PASS${PARTIAL:+ (partial: $PARTIAL)} in ${SECS}s"
else echo "$V: FAIL ($(IFS=,; echo "${FAILS[*]}")) in ${SECS}s"; exit 2; fi

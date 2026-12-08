#!/usr/bin/env bash
# Offline checks that a workflow reads the exit code it means to. Run by `gate.sh olc`.
# 1. Every dozo-* workflow: a step that runs without pipefail (GitHub's default shell is `bash -e`;
#    `shell: bash`, at the step or in the job's defaults, adds pipefail) must not read `$?` or
#    PIPESTATUS in a `||` or `&&` branch of a pipe: there the pipe's status is its last command's,
#    so the branch never runs for the first command's failure.
# 2. dozo-sync's "Check what may be published" step, run as written under `bash -e` with stub git
#    and node: check.mjs's exit code alone decides publish or refuse.
# Usage: publish.test.sh. Exit 0 all pass, 1 a case failed (each is printed).
set -uo pipefail

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ROOT="$(cd "$HERE/../.." && pwd)"
SYNC="$ROOT/.github/workflows/dozo-sync.yml"
WORK=$(mktemp -d "${TMPDIR:-/tmp}/dozo-publish-test.XXXXXX")
FAILED=0
bad() { FAILED=1; echo "[publish.test] FAIL: $*"; }
trap 'rm -rf "$WORK"' EXIT

# pipes <workflow...>: "<file>:<line>: <text>" for each status read after a pipe without pipefail.
pipes() {
  awk '
    function flush(   i) {
      if (!pf && !jobpf) for (i = 1; i <= n; i++) if (L[i] ~ /[^|]\|[^|].*(\|\||&&)[^#]*(\$\?|PIPESTATUS)/) print F ":" N[i] ": " L[i]
      n = 0; pf = 0
    }
    FNR == 1 { flush(); F = FILENAME; jobpf = 0; indef = 0 }
    /^  [A-Za-z0-9_-]+:[[:space:]]*$/ { flush(); jobpf = 0; indef = 0 }
    /^    defaults:/ { indef = 1; next }
    indef && /^    [a-z]/ { indef = 0 }
    indef && /^[[:space:]]+shell: bash[[:space:]]*$/ { jobpf = 1 }
    /^      - / { flush() }
    /^        shell: bash[[:space:]]*$/ { pf = 1 }
    /set -[a-z]*o pipefail|set -o pipefail/ { pf = 1 }
    { s = $0; sub(/^[[:space:]]*#.*/, "", s); L[++n] = s; N[n] = FNR }
    END { flush() }
  ' "$@"
}

# --- 1. the rule, on fixtures, then on every dozo-* workflow ---
mkdir -p "$WORK/wf"
cat >"$WORK/wf/bad.yml" <<'YML'
jobs:
  one:
    steps:
      - name: reads tee's status
        run: |
          check | tee log || rc=${PIPESTATUS[0]}
      - name: fine with pipefail
        shell: bash
        run: |
          check | tee log || rc=$?
      - name: fine, PIPESTATUS read on its own
        run: |
          set +e
          check | tee log
          rc=${PIPESTATUS[0]}
      - name: fine, no pipe
        run: check > log || rc=$?
  two:
    defaults:
      run:
        shell: bash
    steps:
      - name: fine, the job runs bash with pipefail
        run: check | tee log || rc=$?
  three:
    steps:
      - name: reads tee's status again
        run: check | tee log && echo $?
YML
got=$(pipes "$WORK/wf/bad.yml" | sed 's|.*/||')
want=$'bad.yml:6:           check | tee log || rc=${PIPESTATUS[0]}\nbad.yml:28:         run: check | tee log && echo $?'
[ "$got" = "$want" ] || bad "the rule finds '$got', want '$want'"

found=$(cd "$ROOT" && pipes .github/workflows/dozo-*.yml)
[ -z "$found" ] || bad "a step reads a pipe's status without pipefail (use shell: bash, set -o pipefail, or no pipe):
$found"

# --- 2. the publish check's verdict, end to end ---
step=$(awk '
  $0 == "      - name: Check what may be published" { on = 1; next }
  on && /^      - / { exit }
  on && $0 == "        run: |" { body = 1; next }
  body && /^          / { print substr($0, 11); next }
  body && /^[[:space:]]*$/ { print ""; next }
  body { exit }
' "$SYNC")
[ -n "$step" ] || bad "dozo-sync.yml has no step 'Check what may be published' with a run block"
printf '%s\n' "$step" >"$WORK/step.sh"

M=1111111111111111111111111111111111111111 A=2222222222222222222222222222222222222222
U=3333333333333333333333333333333333333333
mkdir -p "$WORK/bin"
cat >"$WORK/bin/git" <<STUB
#!/usr/bin/env bash
case "\$1 \${2:-}" in
  "fetch "*) ;;
  "rev-parse refs/sync/merge") echo $M ;;
  "rev-parse refs/sync/agent") echo $A ;;
  "rev-parse "*) echo $U ;;
  *) exit 1 ;;
esac
STUB
# node: check.mjs as $WORK/node.out and $WORK/node.rc say; its arguments go to $WORK/node.args.
cat >"$WORK/bin/node" <<STUB
#!/usr/bin/env bash
echo "\$*" >"$WORK/node.args"
cat "$WORK/node.out"
exit "\$(cat "$WORK/node.rc")"
STUB
chmod +x "$WORK/bin/git" "$WORK/bin/node"

# publish <check.mjs exit> <its last line> <want exit>: exit 0 publishes the agent's tip, anything
# else nothing; only a refusal may say so.
publish() {
  local rc out
  echo "$1" >"$WORK/node.rc"
  printf 'changed: dozo/x.ts\n%s\n' "$2" >"$WORK/node.out"
  : >"$WORK/output"
  # GitHub's default shell for a step without `shell:`: bash -e, no pipefail.
  out=$(env -i PATH="$WORK/bin:$PATH" RUNNER_TEMP="$WORK" GITHUB_OUTPUT="$WORK/output" UPSTREAM_URL=u \
    RESULT=red BRANCH=sync/upstream-abcdef123 MERGE=$M UPSTREAM=$U bash -e "$WORK/step.sh" 2>&1)
  rc=$?
  [ "$rc" = "$3" ] || bad "check.mjs exit $1 ('$2'): the step exits $rc, want $3: $out"
  if [ "$3" = 0 ]; then
    [ "$(cat "$WORK/output")" = "tip=$A" ] || bad "check.mjs exit $1: outputs are '$(tr '\n' ' ' <"$WORK/output")', want the agent's tip"
    ! grep -qiE 'refus|reject|not published|person' <<<"$out" || bad "check.mjs exit $1: a published branch reads as refused: $out"
  else
    [ ! -s "$WORK/output" ] || bad "check.mjs exit $1: nothing may be published, outputs are $(tr '\n' ' ' <"$WORK/output")"
    grep -q '::error title=Not published::' <<<"$out" || bad "check.mjs exit $1: the refusal is not said: $out"
  fi
}
publish 0 "verdict: publish (44 file(s) changed after the merge)" 0
publish 2 "verdict: refuse (1 file(s) changed after the merge)" 2
publish 3 "verdict: whatever (1 file(s) changed after the merge)" 2
publish 0 "no verdict line" 2
[ "$(cat "$WORK/node.args" 2>/dev/null)" = "dozo/sync-agent/check.mjs main $U $M $A" ] ||
  bad "check.mjs is not given main, upstream's tip, the merge and the agent's tip: $(cat "$WORK/node.args" 2>/dev/null)"

[ "$FAILED" = 0 ] && echo "[publish.test] PASS"
exit "$FAILED"

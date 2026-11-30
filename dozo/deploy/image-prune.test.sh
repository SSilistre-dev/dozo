#!/usr/bin/env bash
# Offline checks of the host's old-image cleanup (image-prune.sh, ship_prune_host in deploy-ship.sh,
# its place in deploy.sh): a stub docker keeps images and containers as files, `remote` runs the
# host's side in the local shell, no ssh is started. Run by `gate.sh olc`.
# Usage: image-prune.test.sh. Exit 0 all pass, 1 a case failed (each is printed).
set -uo pipefail
# The cases set the DOZO_* settings they need; a value exported by the caller (a deploy run, a shell) must not leak in.
while IFS= read -r v; do unset "$v"; done < <(compgen -e | grep '^DOZO_')

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
PRUNE="$HERE/image-prune.sh"
LIB="$HERE/deploy-ship.sh"
DEPLOY="${DEPLOY_SH:-$HERE/deploy.sh}"
WORK=$(mktemp -d "${TMPDIR:-/tmp}/dozo-prune-test.XXXXXX")
FAILED=0
bad() { FAILED=1; echo "[prune.test] FAIL: $*"; }
trap 'rm -rf "$WORK"' EXIT
BIN="$WORK/bin"
mkdir -p "$BIN" "$WORK/images"

# Images are files images/<repo with / as _>~<tag> holding the id and a creation counter; containers
# are lines "<container id> <image id>" in containers. Knobs: FAKE_RM_REFUSE=<ref> (Docker refuses
# that removal), FAKE_PS_FAIL (the container list fails), FAKE_PS_HANG (it hangs), FAKE_IMAGES_FAIL=<repo>
# (listing it fails), FAKE_INSPECT_FAIL=<ref> (inspecting it fails).
cat >"$BIN/docker" <<'STUB'
#!/usr/bin/env bash
W=@WORK@
echo "$*" >>"$W/docker.calls"
f() { printf '%s/images/%s' "$W" "$(printf '%s' "$1" | tr '/:' '_~')"; }
case $1 in
  ps) [ "$*" = "ps -aq" ] || { echo "stub: ps without -aq lists only running containers" >&2; exit 1; }
    [ -z "${FAKE_PS_HANG:-}" ] || sleep 30
    [ -z "${FAKE_PS_FAIL:-}" ] || exit 1; { cut -d" " -f1 "$W/containers" 2>/dev/null || true; } ;;
  inspect) [ "$2 $3" = "-f {{.Image}}" ] || exit 1; shift 3; for c in "$@"; do awk -v c="$c" '$1 == c { print "sha256:" $2 }' "$W/containers"; done ;;
  images)
    [ "$3" = --format ] || exit 1
    repo=$2
    [ "$repo" != "${FAKE_IMAGES_FAIL:-}" ] || exit 1
    for x in "$W/images/"*; do
      [ -e "$x" ] || continue
      ref=$(basename "$x" | tr '_~' '/:')
      [ "${ref%:*}" = "$repo" ] || continue
      echo "2026-11-24 00:00:$(sed -n 2p "$x") +0000 UTC ${ref##*:}"
    done ;;
  image)
    case $2 in
      inspect) [ "$5" != "${FAKE_INSPECT_FAIL:-}" ] || exit 1; x=$(f "$5"); [ -f "$x" ] || exit 1; echo "sha256:$(sed -n 1p "$x")" ;;
      rm)
        case " $* " in *" -f "* | *" --force "*) echo "force used" >>"$W/forced"; exit 1 ;; esac
        [ "$3" != "${FAKE_RM_REFUSE:-}" ] || exit 1
        rm -f "$(f "$3")" ;;
    esac ;;
  *) echo "stub docker: $*" >&2; exit 1 ;;
esac
STUB
sed -i "s#@WORK@#$WORK#" "$BIN/docker"
chmod +x "$BIN/docker"

n=0
# img <repo:tag> [id]: an image created after every earlier one.
img() { n=$((n + 1)); printf '%s\n%02d\n' "${2:-id-${1//[\/:]/-}}" "$n" >"$WORK/images/$(printf '%s' "$1" | tr '/:' '_~')"; }
has() { [ -f "$WORK/images/$(printf '%s' "$1" | tr '/:' '_~')" ]; }
reset() { rm -rf "$WORK/images" "$WORK/containers" "$WORK/docker.calls" "$WORK/forced"; mkdir -p "$WORK/images"; n=0; }
# T<i> are twelve-hex tags in creation order.
T1=111111111111 T2=222222222222 T3=333333333333 T4=444444444444 T5=555555555555 T6=666666666666
REPOS="dozo/supervisor rakazo/computer dozo/app"
every() { for t in "$@"; do for r in $REPOS; do img "$r:$t"; done; done; }
prune() { # prune <mode> <keep> <tag> <previous> [repos...]; the order repository is dozo/app
  local m=$1 k=$2 t=$3 p=$4; shift 4
  # shellcheck disable=SC2086 # REPOS is a space-separated list, one repository per word
  [ $# -gt 0 ] || set -- $REPOS
  OUT=$(env PATH="$BIN:$PATH" bash "$PRUNE" "$m" "$k" "$t" "$p" dozo/app "$@" 2>&1 | tr -s ' ')
  RC=${PIPESTATUS[0]}
}

# The running tag, the previous one and the newest N others stay; older ones go, in every repository.
reset; every $T1 $T2 $T3 $T4 $T5 $T6
prune run 2 $T6 $T5
RC=$?
for r in $REPOS; do
  for gone in $T1 $T2; do ! has "$r:$gone" || bad "keep 2: $r:$gone was kept"; done
  for kept in $T3 $T4 $T5 $T6; do has "$r:$kept" || bad "keep 2: $r:$kept was removed"; done
done
case $OUT in *"removed dozo/app:$T1"*) ;; *) bad "keep 2: no line naming a removal: $OUT" ;; esac

# The running tag is never removed, even when it is the oldest (a rollback).
reset; every $T1 $T2 $T3 $T4 $T5
prune run 1 $T1 $T5
has "dozo/app:$T1" || bad "running oldest: the running tag was removed"
has "dozo/app:$T5" || bad "running oldest: the previous tag was removed"
has "dozo/app:$T4" || bad "running oldest: the newest other was removed"
# shellcheck disable=SC2015 # bad must run when any check in the chain fails
! has "dozo/app:$T2" && ! has "dozo/app:$T3" || bad "running oldest: tags beyond the newest one stayed"

# An image any container uses stays, a stopped one too; Docker is never forced.
reset; every $T1 $T2 $T3 $T4 $T5
printf 'c1 id-rakazo-computer-%s\nc2 id-dozo-app-%s\n' $T1 $T2 >"$WORK/containers"
prune run 1 $T5 $T4
RC=$?
has "rakazo/computer:$T1" || bad "in use: a computer image a container holds was removed"
has "dozo/app:$T2" || bad "in use: an app image a container holds was removed"
# shellcheck disable=SC2015 # bad must run when any check in the chain fails
! has "dozo/app:$T1" && ! has "rakazo/computer:$T2" && ! has "dozo/supervisor:$T1" || bad "in use: unused old images stayed"
case $OUT in *"keep rakazo/computer:$T1 (a container uses it)"*) ;; *) bad "in use: no line saying why it stayed: $OUT" ;; esac
# shellcheck disable=SC2015 # bad must run when any check in the chain fails
[ ! -e "$WORK/forced" ] && ! grep -qE 'image rm.* (-f|--force)( |$)' "$WORK/docker.calls" || bad "in use: docker image rm was forced"
[ "$RC" = 0 ] || bad "in use: want exit 0, got $RC"

# Other projects' images, other tags and other repositories are never listed or touched.
reset; every $T1 $T2 $T3 $T4
img acme/web:aaaaaaaaaaaa; img acme/web:bbbbbbbbbbbb; img dozo/app:latest; img dozo/app-extra:$T1; img dozo/app:old-build
prune run 1 $T4 $T3
for k in acme/web:aaaaaaaaaaaa acme/web:bbbbbbbbbbbb dozo/app:latest dozo/app-extra:$T1 dozo/app:old-build; do
  has "$k" || bad "other images: $k was removed"
done
! has "dozo/app:$T1" || bad "other images: the own old tag stayed"
! grep -qE 'prune|volume|network|builder|system' "$WORK/docker.calls" || bad "other images: a prune, volume or network command was run"
! grep -q 'acme' "$WORK/docker.calls" || bad "other images: docker was asked about another project"

# The running version is never removed, whatever its age or the other settings.
reset; every $T1 $T2 $T3
prune run 1 $T1 $T1
for r in $REPOS; do has "$r:$T1" || bad "running oldest, keep 1: $r:$T1 was removed"; has "$r:$T3" || bad "$r:$T3 newest other removed"; done
! has "dozo/app:$T2" || bad "running oldest, keep 1: the older other was kept"

# Dry run: it says what it would remove and removes nothing.
reset; every $T1 $T2 $T3 $T4
prune dry 1 $T4 $T3
# shellcheck disable=SC2015 # bad must run when any check in the chain fails
for r in $REPOS; do has "$r:$T1" && has "$r:$T2" || bad "dry: $r lost a tag"; done
case $OUT in *"would remove dozo/app:$T1"*) ;; *) bad "dry: no would-remove line: $OUT" ;; esac
! grep -q 'image rm' "$WORK/docker.calls" || bad "dry: docker image rm ran"

# Docker refusing a removal is reported and the rest goes on; exit 1.
reset; every $T1 $T2 $T3 $T4
export FAKE_RM_REFUSE="dozo/app:$T1"; prune run 1 $T5 $T4; unset FAKE_RM_REFUSE
[ "$RC" = 1 ] || bad "refused: want exit 1, got $RC"
has "dozo/app:$T1" || bad "refused: the stub should have kept it"
# shellcheck disable=SC2015 # bad must run when any check in the chain fails
! has "dozo/app:$T2" && ! has "rakazo/computer:$T1" || bad "refused: the others were not removed"
case $OUT in *"could not remove dozo/app:$T1"*) ;; *) bad "refused: no line: $OUT" ;; esac

# Containers that cannot be listed: nothing is removed.
reset; every $T1 $T2 $T3 $T4
export FAKE_PS_FAIL=1; prune run 1 $T4 $T3; unset FAKE_PS_FAIL
# shellcheck disable=SC2015 # bad must run when any check in the chain fails
[ "$RC" = 1 ] && has "dozo/app:$T1" && has "dozo/app:$T2" || bad "ps fails: want exit 1 and nothing removed, got $RC"

# Bad arguments.
reset; every $T1
prune run x $T1 $T1; [ "$RC" = 64 ] || bad "bad keep: want 64, got $RC"
prune run 0 $T1 $T1; [ "$RC" = 64 ] || bad "keep 0: want 64, got $RC"
prune run 2 "" $T1; [ "$RC" = 64 ] || bad "empty running tag: want 64, got $RC"
prune run 2 $T1 "x y"; [ "$RC" = 64 ] || bad "bad previous tag: want 64, got $RC"
prune run 2 latest $T1; [ "$RC" = 64 ] || bad "running tag that is not a release tag: want 64, got $RC"
prune wipe 2 $T1 $T1; [ "$RC" = 64 ] || bad "bad mode: want 64, got $RC"

# deploy.sh side: the settings, a failed cleanup that does not fail the release, the switch.
cat >"$WORK/driver.sh" <<DRV
set -Eeuo pipefail
here="$HERE"
. "$LIB"
say() { printf '[deploy] %s\n' "\$*"; }
die() { printf '[deploy] FAIL: %s\n' "\$*" >&2; exit 2; }
trap 'die "line \$LINENO: \$BASH_COMMAND"' ERR
remote() { bash -c "\$*"; }
ship_validate
eval "\$1"
DRV
drive() { OUT=$(env PATH="$BIN:$PATH" "${@:2}" bash "$WORK/driver.sh" "$1" 2>&1); RC=$?; }
# The driver's remote runs `bash -s -- args` with the script on stdin, as ssh does.
reset; every $T1 $T2 $T3 $T4 $T5 $T6
drive "ship_prune_host $T6 $T5"
[ "$RC" = 0 ] || bad "default: want exit 0, got $RC: $OUT"
# shellcheck disable=SC2015 # bad must run when any check in the chain fails
! has "dozo/app:$T1" && ! has "dozo/app:$T2" && has "dozo/app:$T3" && has "dozo/app:$T4" || bad "default: keep is not 2 newest others plus previous: $OUT"
case $OUT in *"[deploy] host: [prune] removed dozo/app:$T1"*) ;; *) bad "default: removals are not in the deploy log: $OUT" ;; esac
reset; every $T1 $T2 $T3 $T4 $T5 $T6
drive "ship_prune_host $T6 $T5" DOZO_DEPLOY_PRUNE_KEEP=1
# shellcheck disable=SC2015 # bad must run when any check in the chain fails
! has "dozo/app:$T3" && has "dozo/app:$T4" && has "dozo/app:$T5" || bad "keep from the environment: $OUT"
reset; every $T1 $T2
drive "ship_prune_host $T2 $T1" DOZO_DEPLOY_PRUNE=0
[ "$RC" = 0 ] && has "dozo/app:$T1" && [ ! -e "$WORK/docker.calls" ] || bad "DOZO_DEPLOY_PRUNE=0: docker was called or exit $RC"
case $OUT in *"DOZO_DEPLOY_PRUNE=0"*) ;; *) bad "DOZO_DEPLOY_PRUNE=0: no line saying so: $OUT" ;; esac
reset; every $T1 $T2 $T3 $T4 $T5 $T6
drive "ship_prune_host $T6 $T5" DOZO_DEPLOY_PRUNE=dry
# shellcheck disable=SC2015 # bad must run when any check in the chain fails
has "dozo/app:$T1" && case $OUT in *"would remove dozo/app:$T1"*) true ;; *) false ;; esac || bad "dry setting: $OUT"
drive "true" DOZO_DEPLOY_PRUNE=maybe; [ "$RC" = 64 ] || bad "bad DOZO_DEPLOY_PRUNE: want 64, got $RC"
drive "true" DOZO_DEPLOY_PRUNE_KEEP=-1; [ "$RC" = 64 ] || bad "bad DOZO_DEPLOY_PRUNE_KEEP: want 64, got $RC"
drive "true" DOZO_DEPLOY_PRUNE_KEEP=0; [ "$RC" = 64 ] || bad "DOZO_DEPLOY_PRUNE_KEEP=0: want 64, got $RC"
# A cleanup that breaks (the host's Docker refuses the list, or ssh drops) is one WARNING, exit 0.
reset; every $T1 $T2 $T3 $T4
drive "ship_prune_host $T4 $T3" FAKE_PS_FAIL=1
[ "$RC" = 0 ] || bad "cleanup fails: the release would fail (exit $RC): $OUT"
case $OUT in *"WARNING: cleaning old images on the host did not finish"*) ;; *) bad "cleanup fails: no warning line: $OUT" ;; esac
case $OUT in *"FAIL: line"*) bad "cleanup fails: the ERR trap fired: $OUT" ;; esac
drive "remote() { return 255; }; ship_prune_host $T4 $T3"
# shellcheck disable=SC2015 # bad must run when any check in the chain fails
[ "$RC" = 0 ] && case $OUT in *"WARNING"*) true ;; *) false ;; esac || bad "ssh drops: want a warning and exit 0, got $RC: $OUT"

# A previous tag from the panel that is not twelve hex digits never reaches the host's command.
reset; every $T1 $T2 $T3 $T4 $T5 $T6
drive "ship_prune_host $T6 '\$(touch $WORK/injected)'"
[ ! -e "$WORK/injected" ] && [ "$RC" = 0 ] || bad "previous tag: a command in it ran or the run failed (rc $RC): $OUT"
has "dozo/app:$T5" || bad "previous tag not valid: the newest other should still stay"
# A host command that hangs is cut off and is a warning; the lock is not held for ever.
reset; every $T1 $T2 $T3 $T4
drive "ship_prune_host $T4 $T3" FAKE_PS_HANG=1 DOZO_DEPLOY_PRUNE_TIMEOUT=1
[ "$RC" = 0 ] || bad "hang: the release would fail (exit $RC): $OUT"
case $OUT in *"WARNING: cleaning old images on the host timed out"*) ;; *) bad "hang: no timeout warning: $OUT" ;; esac

# One image under two tags: only the old tag goes.
reset; every $T1 $T3 $T4
img dozo/app:$T1 shared; img dozo/app:$T3 shared
prune run 1 $T4 $T3
has "dozo/app:$T3" || bad "two tags: the kept tag of the shared image was removed"
# The same older tags go in every repository, whatever each one's own newest are: the order comes
# from dozo/app, so a repository with a different newest tag still has the three kept ones.
reset; every $T1 $T2 $T3 $T4 $T5
img rakazo/computer:$T6; img rakazo/computer:$T6
prune run 1 $T5 $T4
# shellcheck disable=SC2015 # bad must run when any check in the chain fails
for r in $REPOS; do ! has "$r:$T1" && ! has "$r:$T2" && has "$r:$T3" && has "$r:$T4" && has "$r:$T5" || bad "same tags in every repository: $r differs"; done
has "rakazo/computer:$T6" || bad "a tag only one repository has was touched"

# Docker failing to list or inspect: nothing is removed there, and the exit code says so.
reset; every $T1 $T2 $T3 $T4
export FAKE_IMAGES_FAIL=rakazo/computer; prune run 1 $T4 $T3; unset FAKE_IMAGES_FAIL
# shellcheck disable=SC2015 # bad must run when any check in the chain fails
[ "$RC" = 1 ] && has "rakazo/computer:$T1" && ! has "dozo/app:$T1" || bad "list of one repository fails: want exit 1, only that repository kept (rc $RC)"
case $OUT in *"skipped rakazo/computer"*) ;; *) bad "list fails: no line: $OUT" ;; esac
reset; every $T1 $T2 $T3 $T4
export FAKE_IMAGES_FAIL=dozo/app; prune run 1 $T4 $T3; unset FAKE_IMAGES_FAIL
# shellcheck disable=SC2015 # bad must run when any check in the chain fails
[ "$RC" = 1 ] && has "dozo/app:$T1" && has "rakazo/computer:$T1" || bad "order list fails: want exit 1 and nothing removed (rc $RC)"
reset; every $T1 $T2 $T3 $T4
export FAKE_INSPECT_FAIL="dozo/app:$T1"; prune run 1 $T4 $T3; unset FAKE_INSPECT_FAIL
# shellcheck disable=SC2015 # bad must run when any check in the chain fails
[ "$RC" = 1 ] && has "dozo/app:$T1" && ! has "rakazo/computer:$T1" || bad "image inspect fails: want that tag kept and exit 1 (rc $RC)"
case $OUT in *"keep dozo/app:$T1 (could not check"*) ;; *) bad "inspect fails: no line: $OUT" ;; esac
reset; every $T1 $T2 $T3 $T4
printf 'c1 id-dozo-app-%s\n' $T1 >"$WORK/containers"
prune run 1 $T4 $T3 # `docker ps` without -aq would list nothing here: the stub refuses it
has "dozo/app:$T1" || bad "ps -aq: a stopped container's image was removed"

# The repositories come from ship_repos, and the health job counts the same ones.
# shellcheck disable=SC2013 # ship_repos is one line of space-separated names, read word by word
for r in $(sed -n 's/^ship_repos="\(.*\)"$/\1/p' "$LIB"); do
  grep -q "\"\?$r\"\? " "$HERE/host-jobs.sh" || grep -q "$r" "$HERE/host-jobs.sh" || bad "host-jobs.sh does not count $r"
done
grep -q 'ship_repos' <(sed -n '/^ship_prune_host/,/^}/p' "$LIB") || bad "ship_prune_host does not take the repositories from ship_repos"

# Order in deploy.sh: the cleanup comes after run_tag (which dies on a failed release, so a failed
# release never reaches it) and before the PASS line; the rollback path never calls it.
line() { grep -n "$1" "$DEPLOY" | head -n 1 | cut -d: -f1; }
# shellcheck disable=SC2016 # literal grep patterns for deploy.sh: the \$ must not expand
r=$(line '^run_tag "\$tag" "\$merged"') p=$(line '^ship_prune_host ') ok=$(line 'say "DEPLOY: PASS (\$tag')
[ -n "$r" ] && [ -n "$p" ] && [ -n "$ok" ] && [ "$r" -lt "$p" ] && [ "$p" -lt "$ok" ] ||
  bad "deploy.sh: want run_tag < ship_prune_host < PASS, got ${r:-?} ${p:-?} ${ok:-?}"
[ "$(grep -c 'ship_prune_host' "$DEPLOY")" = 1 ] || bad "deploy.sh: ship_prune_host must be called once, after a deploy only"
rb=$(line 'say "DEPLOY: PASS (rollback') site=$(line 'say "DEPLOY: PASS (site')
[ -n "$rb" ] && [ -n "$site" ] && [ "$p" -gt "$rb" ] && [ "$p" -gt "$site" ] || bad "deploy.sh: the cleanup is not after the rollback and site paths (which exit before it)"
! grep -qE 'docker (system|image|builder|volume|network) prune|image rm.* -f' "$PRUNE" "$LIB" "$DEPLOY" || bad "a prune command or a forced removal is in the scripts"

[ "$FAILED" -eq 0 ] && echo "[prune.test] all pass"
exit "$FAILED"

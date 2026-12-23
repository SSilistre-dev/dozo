#!/usr/bin/env bash
# Offline checks of the host health job (host-jobs.sh health): stub docker, curl, df and journalctl on
# PATH and a fake /proc/meminfo; nothing on this machine is read or touched. Run by `gate.sh olc`.
# Usage: host-jobs.test.sh. Exit 0 all pass, 1 a case failed (each is printed).
set -uo pipefail
# The cases set the DOZO_* settings they need; a value exported by the caller (a deploy run, a shell) must not leak in.
while IFS= read -r v; do unset "$v"; done < <(compgen -e | grep '^DOZO_')

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
JOBS="${HOST_JOBS_SH:-$HERE/host-jobs.sh}"
WORK=$(mktemp -d "${TMPDIR:-/tmp}/dozo-hostjobs-test.XXXXXX")
FAILED=0
bad() { FAILED=1; echo "[hostjobs.test] FAIL: $*"; }
trap 'rm -rf "$WORK"' EXIT
BIN="$WORK/bin"
mkdir -p "$BIN" "$WORK/deploy"
cp "$JOBS" "$WORK/deploy/host-jobs.sh"

# Each stub answers from files in $WORK that a case writes.
cat >"$BIN/docker" <<STUB
#!/bin/bash
W="$WORK"
a="\$*"
rd() { cat "\$W/\$1" 2>/dev/null; return 0; }
case "\$a" in
  "ps -aq --filter volume=dozo_postgres") echo pg ;;
  "inspect -f {{index .Config.Labels \"com.docker.compose.project\"}} pg") echo dozo ;;
  "ps -q -f label=com.docker.compose.project=dozo -f label=com.docker.compose.service="*) echo "svc-\${a##*=}" ;;
  "inspect -f {{.State.Status}}/"*) echo running/healthy ;;
  "exec "*"printenv WEB_ORIGIN") echo http://dozo.test ;;
  "exec "*"printenv RAKAZO_COMPUTER_IMAGE") echo rakazo/computer:abc ;;
  "image inspect rakazo/computer:abc") [ ! -e "\$W/image-gone" ] ;;
  "exec "*) [ ! -e "\$W/api-down" ] ;;
  "info -f "*) echo "\$W/docker-root" ;;
  "volume inspect -f "*) echo "\$W/data" ;;
  "ps -aq -f label=com.docker.compose.project=dozo") rd stack.ids ;;
  "ps -aq -f label=rakazo.botId") rd computers.ids ;;
  "ps -aq") rd stack.ids; rd computers.ids ;;
  "inspect -f {{.Name}} {{.State.OOMKilled}}"*) [ ! -e "\$W/inspect-fail" ] || exit 1; rd oom.txt ;;
  "inspect -f {{.Name}} {{.State.Status}}"*) [ ! -e "\$W/inspect-fail" ] || exit 1; rd computers.txt ;;
  "inspect -f {{.Image}}"*) [ ! -e "\$W/inspect-fail" ] || exit 1; rd images.used ;;
  "system df --format "*) [ ! -e "\$W/df-hang" ] || sleep 30; [ ! -e "\$W/df-fail" ] || exit 1; rd system.df ;;
  "images "*" --format {{.Tag}}") r=\${a#images }; rd "tags.\$(echo \${r%% *} | tr / _)" ;;
  "image ls rakazo/computer"*) rd images.all ;;
  "image inspect -f {{.Size}} "*) echo 1073741824 ;;
  *) echo "unstubbed docker \$a" >&2; exit 99 ;;
esac
STUB
cat >"$BIN/curl" <<'STUB'
#!/bin/sh
echo '<html><title>Dozo</title></html>'
STUB
cat >"$BIN/df" <<STUB
#!/bin/bash
# df -P / df -Pi: the percent comes from \$W/df.<blocks|inodes>.<last path component>, default 10.
kind=blocks; [ "\$1" = -Pi ] && kind=inodes
p=\$(cat "$WORK/df.\$kind.\$(basename "\$2")" 2>/dev/null || echo 10)
echo "Filesystem 1K-blocks Used Available Use% Mounted"
[ "\$p" != - ] || { echo "dev-x - - - - /"; exit 0; }
echo "dev-\$(basename "\$2") 100 \$p \$((100 - p)) \$p% /"
STUB
cat >"$BIN/dmesg" <<'STUB'
#!/bin/sh
echo "[Sat Nov 28 01:00:00 2026] Out of memory: Killed process 1 (old, from boot)"
STUB
cat >"$BIN/journalctl" <<STUB
#!/bin/sh
[ ! -e "$WORK/journal-fail" ] || exit 1
cat "$WORK/journal" 2>/dev/null
exit 0
STUB
chmod +x "$BIN"/*

reset() {
  rm -rf "$WORK"/{stack.ids,computers.ids,oom.txt,computers.txt,images.used,images.all,system.df,df-hang,df-fail,tags.*,journal,api-down,image-gone,journal-fail,inspect-fail,deploy/.health-last,deploy/backups} "$WORK"/df.*
  mkdir -p "$WORK/docker-root" "$WORK/data"
  printf 'MemTotal: 1000000 kB\nMemAvailable: 500000 kB\nSwapTotal: 1000000 kB\nSwapFree: 900000 kB\n' >"$WORK/meminfo"
}
# run [VAR=value...]: the health job; sets OUT and RC.
run() {
  OUT=$(env PATH="$BIN:$PATH" DOZO_MEMINFO="$WORK/meminfo" "$@" bash "$WORK/deploy/host-jobs.sh" health 2>&1)
  RC=$?
}
expect() { # expect <name> <rc> <text or ''>
  [ "$RC" -eq "$2" ] || bad "$1: exit $RC, wanted $2: $OUT"
  [ -z "$3" ] || case $OUT in *"$3"*) ;; *) bad "$1: no \"$3\" in: $OUT" ;; esac
}
refute() { case $OUT in *"$2"*) bad "$1: unexpected \"$2\" in: $OUT" ;; esac; }

reset; run; expect "no computers, nothing wrong" 0 "host-jobs: healthy"
refute "no computers" FAULT
case $OUT in *"computers: 0 running"*"unused computer images: 0"*) ;; *) bad "empty info lines: $OUT" ;; esac

reset; : >"$WORK/image-gone"; run
expect "the computers' image is gone" 1 "FAULT: the bot computers' image rakazo/computer:abc is gone"

reset; echo 85 >"$WORK/df.blocks.docker-root"; run; expect "disk above the warning" 0 "WARN"
reset; echo 95 >"$WORK/df.blocks.docker-root"; run; expect "disk above the fault" 1 "FAULT: the filesystem of docker"
reset; echo 95 >"$WORK/df.inodes.data"; run; expect "inodes above the fault" 1 "inodes 95% used"
reset; echo 95 >"$WORK/df.blocks.docker-root"; run DOZO_DISK_FAULT=99; expect "fault threshold from the environment" 0 "WARN"

reset; echo "Nov 29 kernel: Out of memory: Killed process 42 (postgres)" >"$WORK/journal"; run
expect "kernel oom" 1 "FAULT: the kernel killed"

reset; echo c1 >"$WORK/computers.ids"; echo "/bot1 true 2099-01-01T00:00:00Z" >"$WORK/oom.txt"
printf '/bot1 running 1610612736\n' >"$WORK/computers.txt"; run
expect "container exited OOMKilled" 1 "FAULT: container /bot1 exited out of memory"
reset; echo c1 >"$WORK/computers.ids"; echo "/bot1 true 2001-01-01T00:00:00Z" >"$WORK/oom.txt"
printf '/bot1 running 1\n' >"$WORK/computers.txt"; run; expect "an old OOMKilled is not new" 0 "healthy"

reset; printf 'MemTotal: 1000000 kB\nMemAvailable: 50000 kB\nSwapTotal: 1000000 kB\nSwapFree: 10000 kB\n' >"$WORK/meminfo"
run; expect "swap full and memory low" 1 "FAULT: swap is 99% used"
reset; printf 'MemTotal: 1000000 kB\nMemAvailable: 600000 kB\nSwapTotal: 1000000 kB\nSwapFree: 10000 kB\n' >"$WORK/meminfo"
run; expect "swap full but memory free" 0 "healthy"
reset; printf 'MemTotal: 1000000 kB\nMemAvailable: 10000 kB\nSwapTotal: 0 kB\nSwapFree: 0 kB\n' >"$WORK/meminfo"
run; expect "no swap" 0 "healthy"

reset; printf 'c1\nc2\nc3\n' >"$WORK/computers.ids"
printf '/a running 2147483648\n/b running 1073741824\n/c exited 0\n' >"$WORK/computers.txt"; run
expect "computers counted" 0 "computers: 2 running, memory limits 3.0 GiB together"
reset; printf 'c1\n' >"$WORK/computers.ids"; printf '/a dead 1\n' >"$WORK/computers.txt"; run
expect "dead computer" 1 "FAULT: computer /a is dead"
reset; printf 'c1\nc2\n' >"$WORK/computers.ids"; printf '/a running 1073741824\n/b running 0\n' >"$WORK/computers.txt"; run
expect "computer without a limit" 0 "1 without a memory limit"

# A check that cannot run (an object gone while it looks) is reported, not a crash; real faults stay exit 1.
reset; echo "Nov 29 kernel: Out of memory: Killed process 42" >"$WORK/journal-fail"; touch "$WORK/journal-fail"; run
expect "journal unreadable: no fake fault from dmesg" 0 "kernel log could not be read"
refute "journal unreadable" "FAULT"
reset; echo c1 >"$WORK/computers.ids"; touch "$WORK/inspect-fail"; run
expect "container gone mid-check" 0 "could not run"
reset; echo c1 >"$WORK/computers.ids"; touch "$WORK/inspect-fail"; echo 95 >"$WORK/df.blocks.data"; run
expect "container gone and a real fault" 1 "FAULT: the filesystem of data"
reset; echo "-" >"$WORK/df.inodes.docker-root"; run; expect "inodes not reported" 0 "inodes not reported"
reset; printf 'sha256:aaaaaaaaaaaa\n' >"$WORK/images.all"; printf 'sha256:aaaaaaaaaaaa0000\n' >"$WORK/images.used"; echo c1 >"$WORK/computers.ids"; printf '/a running 1\n' >"$WORK/computers.txt"; run
expect "prefixed image ids match" 0 "unused computer images: 0"

reset; printf 'aaaaaaaaaaaa\nbbbbbbbbbbbb\ncccccccccccc\n' >"$WORK/images.all"
printf 'sha256:aaaaaaaaaaaa0000\n' >"$WORK/images.used"; echo c1 >"$WORK/computers.ids"; printf '/a running 1\n' >"$WORK/computers.txt"; run
expect "unused images" 0 "unused computer images: 2, 2.0 GiB"

reset; printf 'Images|8.8GB (46%%)\nContainers|0B (0%%)\nLocal Volumes|1GB (10%%)\nBuild Cache|15.9GB\n' >"$WORK/system.df"
printf 'a\nb\nc\n' >"$WORK/tags.dozo_app"
run; expect "reclaimable space" 0 "host-jobs: reclaimable: images 8.8GB, build cache 15.9GB; tags: dozo/app 3, dozo/supervisor 0, rakazo/computer 0"
refute "reclaimable space" FAULT
reset; echo 85 >"$WORK/df.blocks.docker-root"; run; refute "reclaimable is only info" "could not run"
# `docker system df` that hangs or fails is one info line: no FAULT, exit 0, and the job stays quick.
reset; touch "$WORK/df-hang"; t0=$(date +%s); run DOZO_DF_TIMEOUT=1; t1=$(date +%s)
expect "system df hangs" 0 "reclaimable: not measured"; refute "system df hangs" FAULT; refute "system df hangs" "could not run"
[ $((t1 - t0)) -lt 10 ] || bad "system df hangs: the health job waited $((t1 - t0))s"
reset; touch "$WORK/df-fail"; run
expect "system df fails" 0 "reclaimable: not measured"; refute "system df fails" FAULT

# An existing check still fails the job.
reset; touch "$WORK/api-down"; run; expect "api down" 1 "does not answer /health"

# The whole check is quick, and a repeated run does not report the same kernel line twice
# (the stub journal ignores --since, so only the state file's time is checked here).
reset; s=$(date +%s%N); run; ms=$((($(date +%s%N) - s) / 1000000))
[ "$ms" -lt 5000 ] || bad "health took ${ms} ms"
[ -s "$WORK/deploy/.health-last" ] || bad "no state file after a run"
echo "[hostjobs.test] health run with stubs: ${ms} ms"

[ "$FAILED" -eq 0 ] && echo "[hostjobs.test] all pass"
exit "$FAILED"

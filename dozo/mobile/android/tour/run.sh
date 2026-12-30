#!/usr/bin/env bash
# Temporary tour runner (tmp/mobile-tour): waits for the system like ../e2e.sh, installs the APK,
# keeps the device log and runs one part of tour.mts.
set -uo pipefail
APK="$1" TREE="$(cd "$2" && pwd)" OUT="$3" PART="$4"
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
mkdir -p "$OUT" && OUT="$(cd "$OUT" && pwd)"
prop() { adb shell getprop "$1" 2> /dev/null | tr -d '\r'; }
t=$SECONDS
until [ "$(prop sys.boot_completed)" = 1 ] && [ "$(prop init.svc.bootanim)" = stopped ] && adb shell pm path android > /dev/null 2>&1; do
  [ $((SECONDS - t)) -lt 300 ] || { echo "no boot"; exit 2; }
  sleep 1
done
timeout 300 adb shell am wait-for-broadcast-idle > /dev/null
adb install -r "$APK" || exit 2
adb logcat -c
adb logcat > "$OUT/logcat.txt" 2>&1 &
logcat=$!
trap 'kill $logcat 2> /dev/null' EXIT
DOZO_WORKSPACE="$TREE" timeout --signal=INT --kill-after=30s 50m \
  node "$TREE/node_modules/tsx/dist/cli.mjs" "$HERE/tour.mts" "$PART" "$OUT" 2>&1 | tee "$OUT/run.log"
status=$?
grep -E 'FATAL EXCEPTION|ANR in |Fatal signal|AndroidRuntime: |ReactNativeJS: .*(Error|Warning)' "$OUT/logcat.txt" | head -n 40 > "$OUT/errors.txt" || true
exit "$status"

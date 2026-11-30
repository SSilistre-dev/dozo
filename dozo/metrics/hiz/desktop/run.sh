#!/usr/bin/env bash
# Cold-start speed of the Linux desktop app (Tauri AppImage) under Xvfb, in Docker only.
# usage: run.sh [runs=5]   Output: dozo/.stage/hiz/desktop/<timestamp>/ (README.md beside this script).
set -uo pipefail
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
FORK="$(cd "$HERE/../../.." && pwd)"
TAG="${HIZ_DESKTOP_TAG:-desktop-v0.8.4}"
REPO="SSilistre-dev/dozo"
SERVER="https://app.dozo.bot"
RUNS="${1:-5}"
IMAGE="dozo-hiz-desktop:ubuntu24.04"
DL="$FORK/.stage/hiz/desktop-dl/$TAG"
OUT="$FORK/.stage/hiz/desktop/$(date +%Y%m%d-%H%M%S)"
LIMITS=(--cpus 3 --memory 6g --shm-size 1g --user "$(id -u):$(id -g)" -e HOME=/tmp)
fail() { echo "HIZ-MASAUSTU: FAIL ($1)"; exit 2; }

mkdir -p "$DL" "$OUT" || fail "cannot create directories"
if [ ! -f "$DL/Dozo-Linux-x86_64.AppImage" ]; then
  gh release download "$TAG" -R "$REPO" -D "$DL" -p 'Dozo-Linux-x86_64.AppImage*' -p 'SHA256SUMS.txt' \
    || fail "download of $TAG"
fi
[ -s "$DL/Dozo-Linux-x86_64.AppImage" ] && [ -s "$DL/Dozo-Linux-x86_64.AppImage.sig" ] || fail "AppImage or .sig missing"

docker build -q -t "$IMAGE" "$HERE" >/dev/null || fail "image build"
DIGEST="$(docker image inspect "$IMAGE" --format '{{.Id}}')"

# Integrity: checksum from the release, then the Tauri updater signature (minisign) against the pinned key.
SIG=unverified
if (cd "$DL" && grep ' Dozo-Linux-x86_64.AppImage$' SHA256SUMS.txt | sha256sum -c --status); then SUM=ok; else SUM=mismatch; fi
if docker run --rm --name dozo-hiz-desktop-verify "${LIMITS[@]}" -v "$DL:/dl:ro" \
     -v "$FORK/desktop/tauri.conf.json:/conf.json:ro" "$IMAGE" bash -c '
  cd /tmp && python3 -I -c "
import json,base64
c=json.load(open(\"/conf.json\"))
open(\"pub\",\"wb\").write(base64.b64decode(c[\"plugins\"][\"updater\"][\"pubkey\"]))
open(\"sig\",\"wb\").write(base64.b64decode(open(\"/dl/Dozo-Linux-x86_64.AppImage.sig\").read()))
" && minisign -V -p pub -x sig -m /dl/Dozo-Linux-x86_64.AppImage' >"$OUT/signature.txt" 2>&1; then
  SIG=verified
fi
echo "sha256: $SUM, signature: $SIG"
[ "$SUM" = ok ] || fail "checksum mismatch"

for n in $(seq 1 "$RUNS"); do
  docker rm -f "dozo-hiz-desktop-$n" >/dev/null 2>&1   # only our own, by exact name
  docker run --rm --name "dozo-hiz-desktop-$n" "${LIMITS[@]}" \
    -v "$DL:/dl:ro" -v "$HERE:/m:ro" -v "$OUT:/out" "$IMAGE" bash -c '
      cd /tmp && cp /dl/Dozo-Linux-x86_64.AppImage app.AppImage && chmod +x app.AppImage \
      && ./app.AppImage --appimage-extract >/dev/null \
      && python3 -I /m/measure.py /tmp/squashfs-root/AppRun /out/run-'"$n"' '"$SERVER" \
    | tail -1 | cut -c1-300
done

cat > "$OUT/meta.json" <<JSON
{"release": "$TAG", "server": "$SERVER", "image": "$IMAGE", "image_id": "$DIGEST",
 "xvfb": "1280x800x24", "poll_interval_s": 0.1, "idle_window_s": 30, "cold_start": "fresh HOME per run",
 "sha256": "$SUM", "signature": "$SIG",
 "appimage_bytes": $(stat -c %s "$DL/Dozo-Linux-x86_64.AppImage"),
 "limits": "3 cpus, 6g memory per container"}
JSON
docker run --rm --name dozo-hiz-desktop-agg "${LIMITS[@]}" -v "$HERE:/m:ro" -v "$OUT:/out" "$IMAGE" \
  python3 -I /m/aggregate.py /out /out/meta.json
rc=$?
cp "$HERE/README.md" "$OUT/README.md"
if [ $rc -eq 0 ]; then echo "HIZ-MASAUSTU: OK"; exit 0; fi
fail "see $OUT"

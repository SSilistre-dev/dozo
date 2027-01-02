#!/usr/bin/env bash
# Runs two checks in the bot computer image, each against a real browser with no network:
# site-sessions-image.py, the signed-in sites script (packages/adapters/src/dozo-site-sessions.script.ts),
# and signed-in-sites-image.py, the page browser's rule for sites a call may not use.
# Exit 0 pass, 2 on any failure. Image: DOZO_COMPUTER_IMAGE (default rakazo/computer:local).
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
IMAGE="${DOZO_COMPUTER_IMAGE:-rakazo/computer:local}"
NAME="dozo-site-sessions-image-$$"
trap 'docker rm -f "$NAME" >/dev/null 2>&1 || true' EXIT INT TERM
docker image inspect "$IMAGE" >/dev/null 2>&1 || { echo "site-sessions-image: no image $IMAGE" >&2; exit 2; }
# The image's own home: the brand renames it, and the script's profile path must match.
home="$(docker image inspect "$IMAGE" --format '{{range .Config.Env}}{{println .}}{{end}}' | sed -n 's/^HOME=//p')"
[ -n "$home" ] || { echo "site-sessions-image: the image sets no HOME" >&2; exit 2; }
for check in site-sessions-image signed-in-sites-image; do
  docker run --rm --name "$NAME" --network none --cpus 2 --memory 4g --shm-size 512m \
    --tmpfs "$home:uid=1000,gid=1000,exec" -e HOME="$home" --entrypoint /usr/bin/env \
    -v "$ROOT/packages/adapters/src/dozo-site-sessions.script.ts:/src/dozo-site-sessions.script.ts:ro" \
    -v "$ROOT/dozo/e2e/$check.py:/src/test.py:ro" \
    "$IMAGE" -u LD_PRELOAD timeout 300 python3 -I /src/test.py || exit 2
done

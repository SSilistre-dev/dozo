#!/usr/bin/env bash
# Offline token benchmark (make token-kiyas). Runs the fixed task set in
# packages/testkit/src/evals/dozo-token-bench*.ts through the real runtime against a fake model,
# in Docker with no network and no keys, prints the difference from dozo/metrics/token-baseline.json,
# rewrites it, and ends with `TOKEN: giris=N cikis=N onbellek_okuma=%NN`.
# Pricing is optional and never invented: DOZO_TOKEN_PRICING=<file> with an EvalPricing JSON
# (USD per million: source, version, input, output, cacheRead, cacheWrite); without it cost is null.
# It measures what ships: the working tree's files (tracked and untracked, not ignored) are copied
# into the container. As in build.sh brand, apply the brand rules and then the fork dependencies.
# The staged lockfile, cached resolutions and unit's dozo-qa-deps volume are read-only.
# Exit 0 done, 2 failure.
set -euo pipefail
initial=$PWD
cd "$(dirname "$0")/../.."
image=${DOZO_NODE_IMAGE:-node:24.24-slim}
vol=${DOZO_TOKEN_DEPS_VOLUME:-dozo-qa-deps}
# shellcheck source=SCRIPTDIR/../docker/unit-tree.sh
. dozo/docker/unit-tree.sh
# This checkout's working copy in the volume (the unit gate keeps one per staged tree).
stage=${DOZO_STAGE_DIR:-$PWD/dozo/.stage}; case "$stage" in /*) ;; *) stage="$initial/${stage#./}" ;; esac
tree=$(unit_tree_dir "$stage/src")
fail() { echo "[token-kiyas] $*" >&2; echo "TOKEN: FAIL"; exit 2; }
command -v docker >/dev/null || fail "docker missing"
docker image inspect "$image" >/dev/null 2>&1 || fail "no $image locally: docker pull $image"
docker volume inspect "$vol" >/dev/null 2>&1 || fail "no $vol volume: run dozo/docker/gate.sh unit once"
[ -f "$stage/src/pnpm-lock.yaml" ] || fail "missing staged lockfile in $stage: run stage, brand and unit"
inputs=(--mount "type=bind,source=$stage/src/pnpm-lock.yaml,target=/stage-lock.yaml,readonly")
if [ -d "$stage/deps-cache/locks" ]; then
  inputs+=(--mount "type=bind,source=$stage/deps-cache/locks,target=/deps-cache/locks,readonly")
fi
if [ -n "${DOZO_TOKEN_PRICING:-}" ]; then
  [ -f "$DOZO_TOKEN_PRICING" ] || fail "pricing file not found"
  inputs+=(-v "$(cd "$(dirname "$DOZO_TOKEN_PRICING")" && pwd)/$(basename "$DOZO_TOKEN_PRICING"):/pricing.json:ro")
fi
# Load tsx directly. The pnpm bin shim adds the unit tree's hoisted workspaces to NODE_PATH.
git ls-files -z -co --exclude-standard | tar --null --ignore-failed-read -T - -cf - 2>/dev/null |
docker run -i --rm --cpus 3 --memory 6g --network none --user "$(id -u):$(id -g)" -e HOME=/tmp \
  -v "$vol:/cache:ro" -v "$PWD/dozo/metrics:/out" "${inputs[@]}" \
  -e TREE="$tree" -e PRICED="${DOZO_TOKEN_PRICING:+1}" "$image" sh -c '
  set -e
  mkdir /tmp/w
  cd /tmp/w
  tar -xf -
  node dozo/brand/apply.mjs --root /tmp/w --strict >/dev/null ||
    { echo "[token-kiyas] brand rules failed: make olc names the rule" >&2; exit 2; }
  sh dozo/metrics/token-deps.sh "$TREE" /stage-lock.yaml /deps-cache
  node --import tsx packages/testkit/src/cli/dozo-token-kiyas.ts /out/token-baseline.json ${PRICED:+/pricing.json}
' || fail "benchmark failed"

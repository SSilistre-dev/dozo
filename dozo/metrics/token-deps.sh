#!/bin/sh
# In the branded working copy. Replay build.sh's dependency lists in order from the
# read-only resolution cache, keyed by the current lock, branded manifest and list.
set -eu
tree=$1
staged=$2
cache=$3
fail() { echo "[token-kiyas] $*. Refresh stage, brand and unit in the same DOZO_STAGE_DIR" >&2; exit 2; }

[ -f dozo/deps/mobile.json ] || fail "missing dozo/deps/mobile.json"
for list in dozo/deps/*.json; do
  node dozo/deps/apply.mjs --root "$PWD" --cache "$cache" --list "$list" --cache-only >/dev/null ||
    fail "cannot replay $list offline"
done

# gate.sh unit records the staged hash before adding its coverage provider. Its own
# working copy's pnpm-lock.yaml can therefore differ from the installed input.
cmp -s pnpm-lock.yaml "$staged" || fail "staged lockfile differs from this working copy"
want=$(sha256sum pnpm-lock.yaml)
[ "$(cat "$tree/node_modules/.dozo-deps" 2>/dev/null)" = "${want%% *}" ] ||
  fail "the deps volume is for another lockfile"

# Keep pnpm's relative workspace links relative to /tmp/w, including @rakazo/adapters.
ln -s "$tree/node_modules" node_modules
for d in "$tree"/packages/*/node_modules; do
  p=${d#"$tree"/}
  [ -d "$d" ] && [ -d "${p%/node_modules}" ] || continue
  cp -a "$d" "$p"
done
cp -a "$tree/packages/db/src/generated" packages/db/src/generated

#!/usr/bin/env bash
# Runs on the Docker host, sent by deploy.sh over ssh after a release is verified healthy:
#   bash -s -- <run|dry> <keep> <running tag> <previous tag> <repository>... < image-prune.sh
# Removes old release tags of the named repositories only. Per repository it keeps the running tag,
# the previous one (the way back) and the <keep> newest others; only twelve-hex-digit tags are
# considered, so `latest` and any other name stay. A tag whose image any container uses, running or
# stopped (a sleeping bot computer keeps its image), is never removed, and `docker image rm` runs
# without force so Docker's own refusal stays in effect. Nothing else is touched: no other
# repository, no volume, network or build cache, no prune command. `dry` only prints. Every decision
# is one `[prune]` line; the exit code is 1 when Docker refused a removal or the containers could
# not be listed, which deploy.sh reports and does not count as a failed release.
set -uo pipefail

mode=${1:-} keep=${2:-} tag=${3:-} previous=${4:-}
shift 4 2>/dev/null || exit 64
case $mode in run | dry) ;; *) exit 64 ;; esac
case $keep in '' | *[!0-9]*) exit 64 ;; esac
[ -n "$tag" ] && [ $# -gt 0 ] || exit 64

used=$(docker ps -aq) || { echo "[prune] skipped: could not list the containers"; exit 1; }
used_ids=""
if [ -n "$used" ]; then
  # shellcheck disable=SC2086 # one id per word
  used_ids=$(docker inspect -f '{{.Image}}' $used | sed 's/^sha256://' | sort -u) ||
    { echo "[prune] skipped: could not read the containers' images"; exit 1; }
fi

removed=0 in_use=0 failed=0
for repo in "$@"; do
  old=$(docker images "$repo" --format '{{.CreatedAt}} {{.Tag}}' | sort -r | awk '{ print $NF }' |
    grep -E '^[0-9a-f]{12}$' | grep -vxF -e "$tag" -e "$previous" | tail -n +"$((keep + 1))" || true)
  for t in $old; do
    id=$(docker image inspect -f '{{.Id}}' "$repo:$t" 2>/dev/null | sed 's/^sha256://') || id=
    if [ -n "$id" ] && grep -qxF "$id" <<<"$used_ids"; then
      echo "[prune] keep $repo:$t (a container uses it)"
      in_use=$((in_use + 1))
    elif [ "$mode" = dry ]; then
      echo "[prune] would remove $repo:$t"
      removed=$((removed + 1))
    elif docker image rm "$repo:$t" >/dev/null 2>&1; then
      echo "[prune] removed $repo:$t"
      removed=$((removed + 1))
    else
      echo "[prune] could not remove $repo:$t (Docker refused)"
      failed=$((failed + 1))
    fi
  done
done
echo "[prune] $mode: $removed $([ "$mode" = dry ] && echo to remove || echo removed), $in_use kept because a container uses them, $failed refused"
[ "$failed" -eq 0 ]

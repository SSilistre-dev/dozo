#!/usr/bin/env bash
# Runs on the Docker host, sent by deploy.sh over ssh after a release is verified healthy:
#   bash -s -- <run|dry> <keep> <running tag> <previous tag> <order repository> <repository>... < image-prune.sh
# Removes old release tags of the named repositories only. The release tags (twelve hex digits) of
# the order repository, newest first, decide which are old: its newest <keep> (1 or more) besides
# the running and previous tag stay, and every repository then loses the same older tags, so a
# rollback finds all of its images. A tag whose image any container uses, running or stopped (a
# sleeping bot computer keeps its image), is never removed, and neither is one that cannot be
# checked. `docker image rm` runs without force, so Docker's own refusal stays in effect. Nothing
# else is touched: no other repository, tag name, volume, network or build cache, no prune command.
# `dry` only prints. Every decision is one `[prune]` line; the exit code is 1 when anything could
# not be read or removed, which deploy.sh reports and does not count as a failed release.
set -uo pipefail

mode=${1:-} keep=${2:-} tag=${3:-} previous=${4:-} order=${5:-}
shift 5 2>/dev/null || exit 64
hex='^[0-9a-f]{12}$'
case $mode in run | dry) ;; *) exit 64 ;; esac
case $keep in '' | *[!0-9]*) exit 64 ;; esac
[ "$keep" -ge 1 ] && [[ $tag =~ $hex ]] && [[ $previous =~ $hex ]] && [ -n "$order" ] && [ $# -gt 0 ] || exit 64

used=$(docker ps -aq) || { echo "[prune] skipped: could not list the containers"; exit 1; }
used_ids=""
if [ -n "$used" ]; then
  # shellcheck disable=SC2086 # one id per word
  used_ids=$(docker inspect -f '{{.Image}}' $used | sed 's/^sha256://' | sort -u) ||
    { echo "[prune] skipped: could not read the containers' images"; exit 1; }
fi

# The release tags of a repository, newest first. Fails when Docker cannot list them.
release_tags() {
  local listed
  listed=$(docker images "$1" --format '{{.CreatedAt}} {{.Tag}}') || return 1
  sort -r <<<"$listed" | awk '{ print $NF }' | { grep -E "$hex" || true; }
}

order_tags=$(release_tags "$order") || { echo "[prune] skipped: could not list the tags of $order"; exit 1; }
old=$(grep -vxF -e "$tag" -e "$previous" <<<"$order_tags" | tail -n +"$((keep + 1))" || true)

removed=0 in_use=0 problems=0
for repo in "$@"; do
  have=$(release_tags "$repo") || { echo "[prune] skipped $repo: could not list its tags"; problems=$((problems + 1)); continue; }
  for t in $old; do
    grep -qxF "$t" <<<"$have" || continue
    id=$(docker image inspect -f '{{.Id}}' "$repo:$t" 2>/dev/null | sed 's/^sha256://') || id=
    if [ -z "$id" ]; then
      echo "[prune] keep $repo:$t (could not check whether a container uses it)"
      problems=$((problems + 1))
    elif grep -qxF "$id" <<<"$used_ids"; then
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
      problems=$((problems + 1))
    fi
  done
done
echo "[prune] $mode: $removed $([ "$mode" = dry ] && echo to remove || echo removed), $in_use kept because a container uses them, $problems problems"
[ "$problems" -eq 0 ]

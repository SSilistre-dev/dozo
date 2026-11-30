#!/usr/bin/env bash
# The port preview router's host pattern, derived from DOZO_PORT_PREVIEW_ORIGIN and checked before
# a deploy hands it to the proxy. Usage:
#   preview-router.sh pattern <origin>
#     prints the HostRegexp pattern for the origin's preview hosts
#   preview-router.sh render <compose.preview.yml> <origin> <app host> [other host...]
#     prints that file with the pattern in place, for `docker compose -f`
# Exit 0, or 1 with the reason on stderr: an origin that is not https://<prefix>*<suffix>.<domain>
# as the app reads it, or a pattern that takes the app's host, another host given, an unrelated
# host or the empty string (Traefik's HostRegexp tests an empty value on every request, so such a
# pattern takes every site on the proxy) or misses a preview host.
set -euo pipefail
# Ranges like [a-z] and case mapping follow the locale; a Turkish one leaves out the i.
export LC_ALL=C

die() {
  printf '[preview-router] %s\n' "$*" >&2
  exit 1
}

# The same shape the api and web accept (parsePortPreviewOrigin), restricted to a deploy: https,
# the scheme's own port, one * in the first of at least three labels.
pattern() {
  local origin before after
  origin=$(printf '%s' "$1" | tr '[:upper:]' '[:lower:]')
  [[ "$origin" =~ ^https://([a-z0-9-]*)\*([a-z0-9-]*)((\.[a-z0-9]([a-z0-9-]*[a-z0-9])?){2,})(:443)?/?$ ]] ||
    die "DOZO_PORT_PREVIEW_ORIGIN must look like https://*.preview.example.com, got '$1'"
  before=${BASH_REMATCH[1]}
  after="${BASH_REMATCH[2]}${BASH_REMATCH[3]}"
  printf '^%s[a-z2-7]{26}%s$\n' "$before" "${after//./\\.}"
}

# A host of the preview pattern, with a label as the app makes them (26 base32 characters).
sample() {
  local origin
  origin=$(printf '%s' "$1" | tr '[:upper:]' '[:lower:]')
  origin=${origin#https://}
  origin=${origin%/}
  origin=${origin%:443}
  printf '%s\n' "${origin/\*/abcdefghijklmnopqrstuvwxyz}"
}

check() {
  local re=$1 origin=$2 host
  shift 2
  [[ "" =~ $re ]] && die "the pattern '$re' matches an empty host, which takes every site on the proxy"
  for host in "$@" example.com unrelated.example preview-disabled.invalid "x.$(sample "$origin")" \
    "$(sample "$origin" | sed 's/^[^.]*//; s/^\.//')"; do
    [ -z "$host" ] || [[ ! "$host" =~ $re ]] || die "the pattern '$re' takes $host"
  done
  [[ "$(sample "$origin")" =~ $re ]] || die "the pattern '$re' misses the preview host $(sample "$origin")"
}

case "${1:-}" in
  pattern)
    [ $# -eq 2 ] || die "usage: $0 pattern <origin>"
    pattern "$2"
    ;;
  render)
    [ $# -ge 4 ] || die "usage: $0 render <compose.preview.yml> <origin> <app host> [other host...]"
    file=$2 origin=$3
    shift 3
    re=$(pattern "$origin")
    check "$re" "$origin" "$@"
    grep -q '@PREVIEW_HOST_PATTERN@' "$file" || die "$file has no @PREVIEW_HOST_PATTERN@ marker"
    # Compose reads $ as its own: the panel interpolates the file, so a literal one is $$.
    re=${re//\$/\$\$}
    marker=@PREVIEW_HOST_PATTERN@
    while IFS= read -r line || [ -n "$line" ]; do
      case "$line" in
        *"$marker"*) printf '%s%s%s\n' "${line%%"$marker"*}" "$re" "${line#*"$marker"}" ;;
        *) printf '%s\n' "$line" ;;
      esac
    done <"$file"
    ;;
  *) die "usage: $0 pattern <origin> | render <compose.preview.yml> <origin> <app host> [other host...]" ;;
esac

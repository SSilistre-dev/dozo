#!/usr/bin/env bash
# The port preview router against a real Traefik (the version the panel's proxy runs): which hosts
# it takes from the other sites on the same proxy. The router's labels are made as a deploy makes
# them (compose.deploy.test.sh checks the same pipeline offline): merged without interpolation,
# interpolated by Compose when a container is created, then read back from that container. Two
# stand-in servers answer "preview" and "other"; the other site's router takes every host at the
# lowest priority, as any other site on the proxy would lose to a rule that is too wide.
# Cases: previews off (no router, even with DOZO_PORT_PREVIEW_HOST_REGEXP set), previews on, the
# rule the live panel holds until this fix ships, and the old default `^$` as a control, which
# must take every host or the harness proves nothing. Run by `gate.sh olc`; needs Docker and the
# two images (CI pulls them). Containers and the network are this run's own, removed by name.
# Usage: preview-router.traefik.test.sh [layer file]. Exit 0 all pass, 1 a case failed.
set -uo pipefail
export LC_ALL=C

REPO="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
LAYER="${1:-$REPO/dozo/deploy/compose.deploy.yml}"
TRAEFIK_IMAGE="${DOZO_TRAEFIK_TEST_IMAGE:-traefik:v3.5.0}"
SERVER_IMAGE="nginx:alpine"
RUN="dozo-prevtest-$$"
TMP=$(mktemp -d)
FAILED=0
bad() { FAILED=1; echo "[traefik.test] FAIL: $*"; }
stop() { echo "[traefik.test] FAIL: $*"; exit 1; }
# shellcheck disable=SC2329 # runs through the EXIT trap below
cleanup() {
  docker rm -f "$RUN-traefik" "$RUN-preview" "$RUN-other" "$RUN-client" "$RUN-stub-web-1" >/dev/null 2>&1
  docker network rm "$RUN" "$RUN-stub_default" >/dev/null 2>&1
  rm -rf "$TMP"
}
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM

for image in "$TRAEFIK_IMAGE" "$SERVER_IMAGE"; do
  docker image inspect "$image" >/dev/null 2>&1 && continue
  if [ -n "${CI:-}" ]; then docker pull -q "$image" >/dev/null || stop "cannot pull $image"
  else stop "$image not present locally; run: docker pull $image"; fi
done

compose_env=(env -i PATH="$PATH" HOME="${HOME:-/tmp}" DOCKER_CONFIG="${DOCKER_CONFIG:-${HOME:-/tmp}/.docker}"
  ${DOCKER_HOST:+DOCKER_HOST="$DOCKER_HOST"} RAKAZO_HOST=dozo.example DOZO_IMAGE_TAG=test
  POSTGRES_PASSWORD=x POSTGRES_APP_PASSWORD=x SANDBOX_SUPERVISOR_TOKEN=x SCREEN_PROXY_SECRET=x)

# web_labels <origin|""> [VAR=value...]: the web container's labels as a deploy would give them.
web_labels() {
  local origin=$1 files=(-f "$REPO/infra/compose/docker-compose.yml" -f "$LAYER")
  shift
  if [ -n "$origin" ]; then
    bash "$REPO/dozo/deploy/preview-router.sh" render "$REPO/dozo/deploy/compose.preview.yml" \
      "$origin" dozo.example dozo.bot >"$TMP/on.yml" || return 1
    files+=(-f "$TMP/on.yml")
  fi
  "${compose_env[@]}" docker compose -p dozo "${files[@]}" config --no-interpolate --format json |
    jq '{services: {web: {image: "'"$SERVER_IMAGE"'", network_mode: "none", labels: .services.web.labels}}}' \
      >"$TMP/stub.json" || return 1
  "${compose_env[@]}" ${origin:+DOZO_PORT_PREVIEW_ORIGIN="$origin"} "$@" \
    docker compose --env-file /dev/null -p "$RUN-stub" -f "$TMP/stub.json" create --quiet-pull >/dev/null 2>&1 ||
    return 1
  docker inspect -f '{{json .Config.Labels}}' "$RUN-stub-web-1"
  docker rm -f "$RUN-stub-web-1" >/dev/null 2>&1
}

# A preview router as the proxy reads it from those labels, or nothing when there is none.
router_of() {
  jq -c 'select(has("traefik.http.routers.dozo-preview.rule")) |
    {rule: ."traefik.http.routers.dozo-preview.rule",
     priority: (."traefik.http.routers.dozo-preview.priority" | tonumber)}'
}

off=$(web_labels "" DOZO_PORT_PREVIEW_HOST_REGEXP='^$') || stop "could not make the web labels (previews off)"
on=$(web_labels 'https://*.preview.dozo.example') || stop "could not make the web labels (previews on)"
# shellcheck disable=SC2016 # literal HostRegexp rules: the backticks and $ must not expand
cases=(
  "off|$(router_of <<<"$off")"
  "on|$(router_of <<<"$on")"
  'panel-today|{"rule":"HostRegexp(`^preview-disabled\\.invalid`)","priority":1004}'
  'control|{"rule":"HostRegexp(`^$`)","priority":1004}'
)
[ "${cases[1]#on|}" != "" ] || stop "previews on: the web container has no preview router"

# One entrypoint per case, so each case's routers see only their own requests.
jq -n --argjson n "${#cases[@]}" '{http: {routers: {}, services: {
    preview: {loadBalancer: {servers: [{url: "http://'"$RUN"'-preview"}]}},
    other: {loadBalancer: {servers: [{url: "http://'"$RUN"'-other"}]}}}}}' >"$TMP/dyn.json"
i=0
for c in "${cases[@]}"; do
  i=$((i + 1))
  router=${c#*|}
  jq --arg ep "c$i" --argjson r "${router:-null}" '
    .http.routers["other-\($ep)"] = {rule: "PathPrefix(`/`)", priority: 1, entryPoints: [$ep], tls: {}, service: "other"}
    | if $r then .http.routers["preview-\($ep)"] = ($r + {entryPoints: [$ep], tls: {}, service: "preview"}) else . end
    | if $ep == "c1" then .http.routers.ready = {rule: "Host(`ready.invalid`)", priority: 9999, entryPoints: [$ep], tls: {}, service: "preview"} else . end
  ' "$TMP/dyn.json" >"$TMP/dyn.next" && mv "$TMP/dyn.next" "$TMP/dyn.json"
done

docker network create "$RUN" >/dev/null || stop "cannot create the network $RUN"
for name in preview other; do
  docker run -d --name "$RUN-$name" --network "$RUN" "$SERVER_IMAGE" sh -c \
    "printf 'server { listen 80; return 200 \"$name\"; }' >/etc/nginx/conf.d/default.conf && exec nginx -g 'daemon off;'" \
    >/dev/null || stop "cannot start the $name server"
done
eps=()
for n in $(seq 1 "${#cases[@]}"); do eps+=("--entrypoints.c$n.address=:$((8440 + n))"); done
docker create --name "$RUN-traefik" --network "$RUN" "$TRAEFIK_IMAGE" "${eps[@]}" \
  --providers.file.filename=/dyn.json --log.level=ERROR >/dev/null || stop "cannot create the proxy"
docker cp "$TMP/dyn.json" "$RUN-traefik:/dyn.json" >/dev/null || stop "cannot give the proxy its routes"
docker start "$RUN-traefik" >/dev/null || stop "cannot start the proxy"

label=abcdefghijklmnopqrstuvwxyz
random="r$RANDOM$RANDOM.example.net"
# case|host|want
expect=(
  "off|dozo.bot|other" "off|$random|other" "off|$label.preview.dozo.example|other"
  "on|$label.preview.dozo.example|preview" "on|dozo.bot|other" "on|$random|other" "on|dozo.example|other"
  "on|preview.dozo.example|other" "on|short.preview.dozo.example|other" "on|x.$label.preview.dozo.example|other"
  "panel-today|dozo.bot|other" "panel-today|$random|other" "panel-today|$label.preview.dozo.example|other"
  "control|dozo.bot|preview" "control|$random|preview"
)
requests=""
for e in "${expect[@]}"; do
  IFS='|' read -r case host _ <<<"$e"
  n=0
  for c in "${cases[@]}"; do n=$((n + 1)); [ "${c%%|*}" = "$case" ] && break; done
  requests+="$((8440 + n)) $host"$'\n'
done
answers=$(printf '%s' "$requests" | docker run -i --rm --name "$RUN-client" --network "$RUN" "$SERVER_IMAGE" sh -c '
  ask() { curl -sk --max-time 5 --connect-to "$2:443:'"$RUN"'-traefik:$1" "https://$2/" || echo unanswered; }
  i=0; until [ "$(ask 8441 ready.invalid)" = preview ]; do i=$((i + 1)); [ $i -lt 100 ] || { echo "proxy not ready"; exit 1; }; sleep 0.2; done
  while read -r port host; do printf "%s\n" "$(ask "$port" "$host")"; done') || stop "the client could not reach the proxy: $answers"

i=0
while IFS= read -r got; do
  IFS='|' read -r case host want <<<"${expect[$i]}"
  [ "$got" = "$want" ] || bad "$case: $host went to '$got', want '$want'"
  i=$((i + 1))
done <<<"$answers"
[ "$i" = "${#expect[@]}" ] || bad "got $i answers for ${#expect[@]} requests"

[ "$FAILED" = 0 ] && echo "[traefik.test] ok (${#expect[@]} requests through $TRAEFIK_IMAGE)"
exit "$FAILED"

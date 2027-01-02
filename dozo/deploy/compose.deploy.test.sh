#!/usr/bin/env bash
# Offline checks of what compose.deploy.yml gives the panel, read from `docker compose config` of
# upstream's compose file with this layer (no daemon, no .env read). Run by `gate.sh olc`.
# Usage: compose.deploy.test.sh [layer file]. Exit 0 all pass, 1 a case failed (each is printed).
set -uo pipefail

REPO="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
LAYER="${1:-$REPO/dozo/deploy/compose.deploy.yml}"
FAILED=0
bad() { FAILED=1; echo "[compose.test] FAIL: $*"; }

# config [VAR=value...]: the merged project as JSON, with the variables a deploy always sets
# (placeholders for the required secrets).
config() { config_of -f "$REPO/infra/compose/docker-compose.yml" -f "$LAYER" -- "$@"; }
# config_of <-f file...> -- [VAR=value...]: the same for the compose files given.
config_of() {
  local files=()
  while [ "$1" != -- ]; do files+=("$1"); shift; done
  shift
  env -i PATH="$PATH" HOME="${HOME:-/tmp}" DOCKER_CONFIG="${DOCKER_CONFIG:-${HOME:-/tmp}/.docker}" \
    RAKAZO_HOST=dozo.example DOZO_IMAGE_TAG=test COMPOSE_PROJECT_NAME=dozo POSTGRES_PASSWORD=x \
    POSTGRES_APP_PASSWORD=x SANDBOX_SUPERVISOR_TOKEN=x SCREEN_PROXY_SECRET=x "$@" \
    docker compose --env-file /dev/null -p dozo "${files[@]}" config --format json
}
# label <json> <service> <key>
label() { jq -r --arg s "$2" --arg k "$3" '.services[$s].labels[$k] // empty' <<<"$1"; }
envv() { jq -r --arg s "$2" --arg k "$3" '.services[$s].environment[$k] // "<unset>"' <<<"$1"; }

base=$(config) || { echo "[compose.test] FAIL: docker compose config"; exit 1; }
set_=$(config TRUSTED_PROXIES=dokploy-traefik DOZO_ORIGIN_SOURCE_RANGE=198.51.100.0/24,2001:db8::/32 \
  RAKAZO_DEPLOYED_MIGRATIONS=first,second \
  DOZO_PLUGIN_SUBMISSIONS=open DOZO_SITE_SIGN_INS=on) || { echo "[compose.test] FAIL: docker compose config (variables set)"; exit 1; }

[ "$(envv "$base" migrate RAKAZO_DEPLOYED_MIGRATIONS)" = "" ] || bad "unknown history must hold deferred migrations"
[ "$(envv "$set_" migrate RAKAZO_DEPLOYED_MIGRATIONS)" = "first,second" ] || bad "migration history does not reach migrate"

# The API's trusted proxies come from the panel; unset leaves upstream's default.
[ "$(envv "$base" api TRUSTED_PROXIES)" = "" ] || bad "TRUSTED_PROXIES unset: want empty, got '$(envv "$base" api TRUSTED_PROXIES)'"
[ "$(envv "$set_" api TRUSTED_PROXIES)" = "dokploy-traefik" ] || bad "TRUSTED_PROXIES does not reach the api"

# The api's database pool is larger than upstream's 4 and reaches only the api (the worker keeps its
# own default). With 2 api processes and 2 workers at a deploy, each holding its pool + 3 (api) or
# 11 (worker) connections, Postgres' 97 usable stay clear: the value must keep 20+ spare.
[ "$(envv "$base" api DB_POOL_MAX)" = "16" ] || bad "DB_POOL_MAX: want 16 on the api by default, got '$(envv "$base" api DB_POOL_MAX)'"
[ "$(envv "$(config DOZO_API_DB_POOL_MAX=12)" api DB_POOL_MAX)" = "12" ] || bad "DOZO_API_DB_POOL_MAX does not reach the api"
[ "$(envv "$base" worker DB_POOL_MAX)" = "<unset>" ] || bad "DB_POOL_MAX reaches the worker: '$(envv "$base" worker DB_POOL_MAX)'"
[ $((2 * ($(envv "$base" api DB_POOL_MAX) + 3) + 2 * 11 + 2)) -le 77 ] || bad "DB_POOL_MAX leaves under 20 of Postgres' 97 connections spare at a deploy"

# The panel's nightly clean-up removes every image no container uses. One service that keeps running
# holds the image the supervisor starts bot computers from; `computer` itself must still exit.
held=$(jq -r '.services["computer-image"] | "\(.image) \(.restart) \(.entrypoint | join(" "))"' <<<"$base")
[ "$held" = "$(envv "$base" supervisor RAKAZO_COMPUTER_IMAGE) unless-stopped sleep infinity" ] || bad "computer-image does not hold the supervisor's computer image: '$held'"
# The panel adds a network to every service, and Compose refuses one that also sets network_mode: the
# whole deployment is rejected, and with it the rollback.
moded=$(jq -r '.services | to_entries[] | select(.value.network_mode) | .key' <<<"$base")
[ -z "$moded" ] || bad "network_mode is set, which the panel's own network makes invalid: $moded"
[ "$(jq -r '.services.computer.command | join(" ")' <<<"$base")" = true ] || bad "computer no longer exits, and the supervisor waits for it to"

# Port previews: off unless the panel sets them. The address pattern reaches the three services
# that read it. The preview router exists only in compose.preview.yml, which deploy.sh renders and
# adds when the origin is set: built here as deploy.sh does (merged without interpolation, then
# interpolated with the panel's environment, as the panel does), and read as the proxy gets it,
# with Compose's $$ escapes undone. A pattern that matches the empty string takes every host on
# Traefik's proxy, whatever the request's Host (preview-router.traefik.test.sh shows it).
for svc in api worker web; do
  [ "$(envv "$base" "$svc" DOZO_PORT_PREVIEW_ORIGIN)" = "" ] || bad "DOZO_PORT_PREVIEW_ORIGIN unset: want empty on $svc"
done
routers_like() { jq -r --arg s "$2" '.services[$s].labels // {} | keys[] | select(test("^traefik\\.http\\.(routers|middlewares)\\.dozo-preview"))' <<<"$1"; }
for v in '' '^$' '.*'; do
  off=$(config ${v:+DOZO_PORT_PREVIEW_HOST_REGEXP="$v"}) || { bad "docker compose config (DOZO_PORT_PREVIEW_HOST_REGEXP='$v')"; continue; }
  for svc in $(jq -r '.services | keys[]' <<<"$off"); do
    [ -z "$(routers_like "$off" "$svc")" ] || bad "previews off (DOZO_PORT_PREVIEW_HOST_REGEXP='$v'): $svc still has a preview router"
  done
done
# deployed <origin> [VAR=value...]: the project the panel runs, as JSON, with the router rendered.
PREVIEW_TMP=$(mktemp -d)
trap 'rm -rf "$PREVIEW_TMP"' EXIT
deployed() {
  local origin=$1
  shift
  bash "$REPO/dozo/deploy/preview-router.sh" render "$REPO/dozo/deploy/compose.preview.yml" "$origin" dozo.example dozo.bot >"$PREVIEW_TMP/on.yml" || return 1
  env -i PATH="$PATH" HOME="${HOME:-/tmp}" DOCKER_CONFIG="${DOCKER_CONFIG:-${HOME:-/tmp}/.docker}" \
    docker compose -p dozo -f "$REPO/infra/compose/docker-compose.yml" -f "$LAYER" -f "$PREVIEW_TMP/on.yml" \
    config --no-interpolate >"$PREVIEW_TMP/merged.yml" || return 1
  config_of -f "$PREVIEW_TMP/merged.yml" -- DOZO_PORT_PREVIEW_ORIGIN="$origin" "$@"
}
real() { label "$@" | sed 's/\$\$/$/g'; }
preview=$(deployed 'https://*.preview.dozo.example' DOZO_PORT_PREVIEW_HOST_REGEXP='^$') || { echo "[compose.test] FAIL: the deployed project (previews set)"; exit 1; }
for svc in api worker web; do
  [ "$(envv "$preview" "$svc" DOZO_PORT_PREVIEW_ORIGIN)" = 'https://*.preview.dozo.example' ] || bad "DOZO_PORT_PREVIEW_ORIGIN does not reach $svc"
done
# shellcheck disable=SC2016 # the backticks are literal label text
[ "$(real "$preview" web traefik.http.routers.dozo-preview.rule)" = 'HostRegexp(`^[a-z2-7]{26}\.preview\.dozo\.example$`)' ] || bad "preview router: want the pattern derived from the origin, got '$(real "$preview" web traefik.http.routers.dozo-preview.rule)'"
# shellcheck disable=SC2016 # the backticks are literal label text
[ "$(real "$(deployed 'https://p-*.dozo.example')" web traefik.http.routers.dozo-preview.rule)" = 'HostRegexp(`^p-[a-z2-7]{26}\.dozo\.example$`)' ] || bad "preview router: the one-level pattern is not derived from its origin"
[ "$(label "$preview" web traefik.http.routers.dozo-preview.service)" = dozo-app ] || bad "preview router: want the web container"
[ "$(label "$preview" web traefik.http.routers.dozo-preview.priority)" = 1004 ] || bad "preview router: want priority 1004, over the app's routers"
case ",$(label "$preview" web traefik.http.routers.dozo-preview.middlewares)," in
  *,dozo-app-origin,*) ;; *) bad "preview router does not use dozo-app-origin" ;;
esac
for svc in $(jq -r '.services | keys[]' <<<"$preview"); do
  [ "$svc" = web ] || [ -z "$(routers_like "$preview" "$svc")" ] || bad "previews on: $svc has a preview router"
done
for o in '' '.*' 'https://*.com' 'http://*.preview.dozo.example' 'https://a.*.dozo.example' 'https://*.dozo.example:8443'; do
  ! deployed "$o" >/dev/null 2>&1 || bad "preview router: the origin '$o' was not refused"
done
# A pattern that would take the app's own host is refused, not deployed.
! bash "$REPO/dozo/deploy/preview-router.sh" render "$REPO/dozo/deploy/compose.preview.yml" 'https://*.dozo.example' abcdefghijklmnopqrstuvwxyz.dozo.example >/dev/null 2>&1 ||
  bad "preview router: a pattern that takes the app's host was not refused"
[ "$(envv "$(config WEB_ORIGIN=https://dozo.example)" web WEB_ORIGIN)" = https://dozo.example ] || bad "WEB_ORIGIN does not reach web, whose preview proxy sends visitors to the app"
[ "$(envv "$(config DOZO_SITE_ORIGIN=https://site.example)" api DOZO_SITE_ORIGIN)" = https://site.example ] || bad "DOZO_SITE_ORIGIN does not reach the api"

# Plugin submissions are closed in the api unless the panel opens them.
[ "$(envv "$base" api DOZO_PLUGIN_SUBMISSIONS)" = "closed" ] || bad "DOZO_PLUGIN_SUBMISSIONS: want closed by default, got '$(envv "$base" api DOZO_PLUGIN_SUBMISSIONS)'"
[ "$(envv "$set_" api DOZO_PLUGIN_SUBMISSIONS)" = "open" ] || bad "DOZO_PLUGIN_SUBMISSIONS does not reach the api"

# Signed-in sites are off in the api and the worker unless the panel turns them on for both.
for service in api worker; do
  [ "$(envv "$base" "$service" DOZO_SITE_SIGN_INS)" = "off" ] || bad "DOZO_SITE_SIGN_INS: want off by default in $service"
  [ "$(envv "$set_" "$service" DOZO_SITE_SIGN_INS)" = "on" ] || bad "DOZO_SITE_SIGN_INS does not reach $service"
done

# The hosted login keys reach the api only, and only when the panel sets them. A key that belongs
# to a computer's own server (the relay agent's) never reaches any service here.
keys=$(config HOSTED_LOGIN_SIGNING_KEY=signing-key HOSTED_LOGIN_OVERLAP_KEY=overlap-key \
  DOZO_RELAY_AGENT_KEY=relay-key) || { echo "[compose.test] FAIL: docker compose config (keys set)"; exit 1; }
for k in HOSTED_LOGIN_SIGNING_KEY HOSTED_LOGIN_OVERLAP_KEY; do
  want=$([ "$k" = HOSTED_LOGIN_SIGNING_KEY ] && echo signing-key || echo overlap-key)
  [ "$(envv "$keys" api "$k")" = "$want" ] || bad "$k does not reach the api"
  [ "$(envv "$base" api "$k")" = "<unset>" ] || bad "$k unset: want it absent from the api, got '$(envv "$base" api "$k")'"
  for svc in $(jq -r '.services | keys[]' <<<"$keys"); do
    [ "$svc" = api ] && continue
    [ "$(envv "$keys" "$svc" "$k")" = "<unset>" ] || bad "$k reaches $svc"
  done
done
for svc in $(jq -r '.services | keys[]' <<<"$keys"); do
  [ "$(envv "$keys" "$svc" DOZO_RELAY_AGENT_KEY)" = "<unset>" ] || bad "DOZO_RELAY_AGENT_KEY reaches $svc"
done

# Every router of this layer but the closed one goes through its container's origin allowlist,
# which lets everyone in unless DOZO_ORIGIN_SOURCE_RANGE is set.
for svc in api web; do
  origin="dozo-${svc/web/app}-origin"
  range="traefik.http.middlewares.$origin.ipallowlist.sourcerange"
  [ "$(label "$base" "$svc" "$range")" = "0.0.0.0/0,::/0" ] || bad "$origin: want everyone by default, got '$(label "$base" "$svc" "$range")'"
  [ "$(label "$set_" "$svc" "$range")" = "198.51.100.0/24,2001:db8::/32" ] || bad "$origin: DOZO_ORIGIN_SOURCE_RANGE does not reach it"
  routers=$(jq -r --arg s "$svc" '.services[$s].labels | keys[] | capture("^traefik\\.http\\.routers\\.(?<r>[^.]+)\\.rule$").r' <<<"$base")
  [ -n "$routers" ] || bad "$svc: no routers"
  for r in $routers; do
    [ "$r" = dozo-api-closed ] && continue
    case ",$(label "$base" "$svc" "traefik.http.routers.$r.middlewares")," in
      *",$origin,"*) ;; *) bad "router $r does not use $origin" ;;
    esac
  done
done

# The app's pages and assets send Referrer-Policy strict-origin-when-cross-origin; shared pages
# keep no-referrer and nothing stricter is overridden there.
referrer() { # router -> the referrer policies of its middlewares, in order
  local m
  for m in $(label "$base" web "traefik.http.routers.$1.middlewares" | tr ',' ' '); do
    label "$base" web "traefik.http.middlewares.$m.headers.referrerPolicy"
  done | paste -sd, -
}
for r in dozo-app dozo-app-assets; do
  [ "$(referrer "$r")" = "strict-origin-when-cross-origin" ] || bad "$r: Referrer-Policy want strict-origin-when-cross-origin, got '$(referrer "$r")'"
done
[ "$(referrer dozo-app-shared)" = "no-referrer" ] || bad "dozo-app-shared: Referrer-Policy want no-referrer only, got '$(referrer dozo-app-shared)'"

# The MCP endpoint's OAuth metadata goes to the api, and only that /.well-known/ path: the passkey
# association files stay on the web container. While the api is down its paths answer 502 instead
# of falling through to the web container, so that router takes the same paths.
api_rule=$(label "$base" api traefik.http.routers.dozo-api.rule)
# shellcheck disable=SC2016 # the backticks are literal label text
case "$api_rule" in
  *'PathPrefix(`/.well-known/oauth-protected-resource`)'*) ;;
  *) bad "dozo-api does not take /.well-known/oauth-protected-resource: $api_rule" ;;
esac
for svc in api web; do
  for r in $(jq -r --arg s "$svc" '.services[$s].labels | keys[] | capture("^traefik\\.http\\.routers\\.(?<r>[^.]+)\\.rule$").r' <<<"$base"); do
    rule=$(label "$base" "$svc" "traefik.http.routers.$r.rule")
    # shellcheck disable=SC2016 # the backticks are literal label text
    rest=${rule//'PathPrefix(`/.well-known/oauth-protected-resource`)'/}
    case "$rest" in *well-known*) bad "router $r takes another /.well-known/ path: $rule" ;; esac
  done
done
[ "$(label "$base" web traefik.http.routers.dozo-app-noapi.rule)" = "$api_rule" ] ||
  bad "dozo-app-noapi does not take the same paths as dozo-api"

# Deploys without a gap (README): the proxy routes to a new api or web only once it answers, and
# probes it every second while it starts; bridge.sh takes a running one out of the proxy with the
# marker its check honours, within 30 seconds; the api gets the 30 seconds its shutdown expects.
for svc in api web; do
  hc=$(jq -c --arg s "$svc" '.services[$s].healthcheck // {}' <<<"$base")
  [ "$(jq -r '.test | join(" ")' <<<"$hc" 2>/dev/null)" != "" ] || bad "$svc: no health check"
  [ "$(jq -r '.start_interval // empty' <<<"$hc")" = "1s" ] || bad "$svc: health check start_interval want 1s, got '$(jq -r '.start_interval // empty' <<<"$hc")'"
  [ -n "$(jq -r '.start_period // empty' <<<"$hc")" ] || bad "$svc: health check has no start_period"
  case "$(jq -r '.test | join(" ")' <<<"$hc" 2>/dev/null)" in
    "CMD-SHELL test ! -e /dev/shm/dozo-drain && "*) ;; *) bad "$svc: health check ignores /dev/shm/dozo-drain" ;;
  esac
  drain=$(jq -r '((.interval // "30s") | rtrimstr("s") | tonumber) * (.retries // 3)' <<<"$hc" 2>/dev/null)
  [ "${drain:-999}" -le 30 ] 2>/dev/null || bad "$svc: a marked container fails its check only after ${drain}s (interval x retries, want 30 or less)"
done
[ "$(jq -r '.services.api.stop_grace_period // empty' <<<"$base")" = "30s" ] ||
  bad "api: stop_grace_period want 30s, got '$(jq -r '.services.api.stop_grace_period // empty' <<<"$base")'"

# bridge.sh's copy of a running api or web (built here from what Compose would give the container)
# keeps the proxy labels exactly, so the proxy merges it into the same service, and nothing that
# makes Compose treat it as part of the stack: no Compose label, no published port, no DNS alias.
# It names the container it stands in for, restarts with Docker as that one does, keeps the
# environment and runs the service's health check.
for svc in api web; do
  inspect=$(jq --arg s "$svc" '.services[$s] as $c | {
      Image: "sha256:test", Id: "original-id",
      Config: {Image: $c.image, Env: ["SECRET_KEY=a value\nwith a newline"], Cmd: $c.command,
        WorkingDir: $c.working_dir, User: "node",
        Labels: ($c.labels + {"com.docker.compose.project": "dozo", "com.docker.compose.service": $s})},
      HostConfig: {Memory: 1, RestartPolicy: {Name: "unless-stopped"},
        PortBindings: {"3100/tcp": [{HostIp: "127.0.0.1", HostPort: "3100"}]}},
      NetworkSettings: {Networks: {dozo: {Aliases: [$s]}, dozo_default: {Aliases: [$s]}}}
    }' <<<"$base")
  copy=$(bash "$REPO/dozo/deploy/bridge.sh" spec "$svc" <<<"$inspect") || { bad "bridge.sh spec $svc failed"; continue; }
  [ "$(jq -c '.Labels | del(."dozo.bridge.original")' <<<"$copy")" = "$(jq -c --arg s "$svc" '.services[$s].labels | with_entries(select(.key | startswith("traefik.")))' <<<"$base")" ] ||
    bad "bridge copy of $svc: proxy labels differ from the service's"
  [ "$(jq -r '.Labels | keys[] | select(startswith("traefik.") | not)' <<<"$copy")" = "dozo.bridge.original" ] || bad "bridge copy of $svc keeps a label other than the proxy's"
  [ "$(jq -r '.Labels."dozo.bridge.original"' <<<"$copy")" = "original-id" ] || bad "bridge copy of $svc does not name its original"
  [ "$(jq -r '.HostConfig.RestartPolicy.Name' <<<"$copy")" = "unless-stopped" ] || bad "bridge copy of $svc does not restart with Docker"
  [ "$(jq -r '.HostConfig.PortBindings // "none"' <<<"$copy")" = "none" ] || bad "bridge copy of $svc publishes a port"
  [ "$(jq -c '[.NetworkingConfig.EndpointsConfig[] | .Aliases // empty] | add // []' <<<"$copy")" = "[]" ] || bad "bridge copy of $svc takes a DNS alias"
  [ "$(jq -c '.NetworkingConfig.EndpointsConfig | keys' <<<"$copy")" = '["dozo","dozo_default"]' ] || bad "bridge copy of $svc is not on the same networks"
  [ "$(jq -c '.Env' <<<"$copy")" = "$(jq -c '.Config.Env' <<<"$inspect")" ] || bad "bridge copy of $svc changes the environment"
  [ "$(jq -r '.Image' <<<"$copy")" = "sha256:test" ] || bad "bridge copy of $svc runs another image"
  # The same check as the service's, with the copy's own cadence.
  [ "$(jq -r '.Healthcheck.Test | join(" ")' <<<"$copy")" = "$(jq -r --arg s "$svc" '.services[$s].healthcheck.test | join(" ")' <<<"$base")" ] ||
    bad "bridge copy of $svc does not run the service's health check"
done

[ "$FAILED" = 0 ] && echo "[compose.test] ok"
exit "$FAILED"

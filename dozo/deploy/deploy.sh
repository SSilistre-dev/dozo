#!/usr/bin/env bash
# Deploys the committed tree (HEAD) to a host that a Dokploy panel manages: stage, brand, build
# the images here and send them to the host (or build them on the host), hand the panel the merged
# compose file and the image tag, wait for the panel's deployment, then check health. Settings,
# first-time setup and rollback: dozo/deploy/README.md. Exits 2 on any failure and 64 on a usage error.
set -Eeuo pipefail

here=$(cd "$(dirname "$0")" && pwd)
repo=$(cd "$here/../.." && pwd)
# shellcheck source=SCRIPTDIR/deploy-lock.sh
. "$here/deploy-lock.sh"
# shellcheck source=SCRIPTDIR/deploy-build-limit.sh
. "$here/deploy-build-limit.sh"
# shellcheck source=SCRIPTDIR/deploy-ship.sh
. "$here/deploy-ship.sh"

say() { printf '[deploy] %s\n' "$*"; }
die() {
  printf '[deploy] FAIL: %s\n' "$*" >&2
  exit 2
}
trap 'die "line $LINENO: $BASH_COMMAND"' ERR

usage() {
  cat >&2 <<'EOF'
Usage: dozo/deploy/deploy.sh [deploy | rollback <tag> | owner | site]
  deploy          stage HEAD, brand, build the images, deploy, check health (default)
  rollback <tag>  run a tag whose images are still on the host
  owner           create the owner's account (asks for email and password)
  site            publish dozo/landing (HEAD) as its own static service
EOF
  exit 64
}

action=${1:-deploy}
case "$action" in
  deploy | owner | site) [ $# -le 1 ] || usage ;;
  rollback) [ $# -eq 2 ] || usage ;;
  *) usage ;;
esac

for tool in git rsync ssh curl jq docker; do
  command -v "$tool" >/dev/null || die "$tool is not installed"
done

conf=${DOZO_DEPLOY_CONF:-$HOME/.config/dozo/deploy.conf}
[ -r "$conf" ] || die "no settings file at $conf (dozo/deploy/README.md, Settings)"
# shellcheck source=/dev/null
. "$conf"
for name in DOZO_DEPLOY_SSH DOZO_DEPLOY_DOMAIN DOKPLOY_URL DOKPLOY_COMPOSE_ID; do
  [ -n "${!name:-}" ] || die "$name is not set in $conf"
done
# A bad build setting stops the run here, before any ssh.
[ "$action" != deploy ] || { ship_validate; build_limit_validate; }
remote_dir=${DOZO_DEPLOY_DIR:-/opt/dozo}
timeout=${DOZO_DEPLOY_TIMEOUT:-900}
if [ -z "${DOKPLOY_API_KEY:-}" ]; then
  [ -n "${DOKPLOY_API_KEY_CMD:-}" ] || die "set DOKPLOY_API_KEY, or DOKPLOY_API_KEY_CMD in $conf"
  DOKPLOY_API_KEY=$(eval "$DOKPLOY_API_KEY_CMD") || die "DOKPLOY_API_KEY_CMD failed"
fi

# panel <procedure> [curl arguments]. The key goes through a config file descriptor, never argv.
panel() {
  local procedure=$1
  shift
  curl -fsS -m 60 -K <(printf 'header = "x-api-key: %s"\n' "$DOKPLOY_API_KEY") \
    -H 'content-type: application/json' "$@" "$DOKPLOY_URL/api/$procedure"
}

# A quiet command (the image build prints nothing for minutes) leaves the connection idle, and a
# network that drops idle connections does not tell the client: without these ssh waits for ever.
# With them it exits 255 about a minute after the host stops answering.
alive=(-o ServerAliveInterval=15 -o ServerAliveCountMax=4)
export RSYNC_RSH="ssh ${alive[*]}"

remote() { ssh -o BatchMode=yes "${alive[@]}" "$DOZO_DEPLOY_SSH" "$@"; }

compose_json() { panel "compose.one?composeId=$DOKPLOY_COMPOSE_ID"; }

# What a run leaves behind, cleared on any exit: the temporary stage and the outage probe. The
# copies of the api and web that bridge.sh keeps serving are retired on the host by its own
# `watch`, whatever happens to this run; a run that ends before the panel started puts the
# originals back at once.
stage="" probe_dir="" probe_pid="" bridged="" panel_started=""
stop_probe() {
  kill "$probe_pid" 2>/dev/null || true
  wait "$probe_pid" 2>/dev/null || true
  probe_pid=""
  sed 's/^/[deploy] /' "$probe_dir/summary"
}
finish() {
  [ -z "$probe_pid" ] || stop_probe
  if [ -n "$bridged" ] && [ -z "$panel_started" ]; then
    bridge restore "$bridged" || true
  elif [ -n "$bridged" ]; then
    say "the host retires the copies of api and web once those run healthy ($remote_dir/bridge.log)"
  fi
  rm -rf ${stage:+"$stage"} ${probe_dir:+"$probe_dir"}
  lock_release
}
trap finish EXIT

bridge() { remote "DOZO_BRIDGE_LOG=$remote_dir/bridge.log" bash "$remote_dir/bridge.sh" "$@"; }

# The panel runs the stack under its own project name; containers are found by that label.
project_name() { compose_json | jq -er '.appName'; }

# restore_compose <what the panel held>: only the compose file; the rollback sets the tag itself.
restore_compose() {
  printf '%s' "$1" | jq -e --arg id "$DOKPLOY_COMPOSE_ID" '(.composeFile // "") | select(. != "") |
    {composeId: $id, composeFile: ., sourceType: "raw"}' |
    panel compose.update --data-binary @- >/dev/null
}

# run_tag <tag> [merged compose file]: point the panel at the tag, deploy, wait, check health.
run_tag() {
  local tag=$1 file=${2:-} current env before status project migrations=""
  project=$(project_name)
  # The environment holds secrets: it stays in memory and in pipes, never in an argument or a file.
  current=$(compose_json)
  env=$(printf '%s' "$current" | jq -r '.env // ""')
  previous=$(printf '%s\n' "$env" | sed -n 's/^DOZO_IMAGE_TAG=//p')
  before=$(printf '%s' "$current" | jq -r '[.deployments[]?.createdAt] | max // ""')
  if [ -z "$file" ]; then
    local applied
    applied=$(remote bash -s -- "$project" <<'EOF'
set -euo pipefail
pg=$(docker ps -q -f "label=com.docker.compose.project=$1" -f label=com.docker.compose.service=postgres)
docker exec "$pg" sh -c 'exec psql -XqAt -v ON_ERROR_STOP=1 -U "$POSTGRES_USER" -d "$POSTGRES_DB" -c "
  SELECT migration_name FROM _prisma_migrations WHERE finished_at IS NOT NULL AND rolled_back_at IS NULL"'
EOF
    ) || die "cannot verify the database migration history before rollback"
    ship_rollback_check "$previous" "$tag" "$applied"
  fi
  migrations=$(ship_prepare_migrations "$previous")
  [ -n "$file" ] || migrations=""
  env=$(
    printf '%s\n' "$env" | sed '/^DOZO_IMAGE_TAG=/d; /^RAKAZO_DEPLOYED_MIGRATIONS=/d'
    printf 'DOZO_IMAGE_TAG=%s\n' "$tag"
    printf 'RAKAZO_DEPLOYED_MIGRATIONS=%s\n' "$migrations"
  )
  printf '%s\n' "$env" |
    if [ -n "$file" ]; then
      jq -Rs --arg id "$DOKPLOY_COMPOSE_ID" --rawfile compose "$file" \
        '{composeId: $id, env: ., composeFile: $compose, sourceType: "raw"}'
    else
      jq -Rs --arg id "$DOKPLOY_COMPOSE_ID" '{composeId: $id, env: .}'
    fi | panel compose.update --data-binary @- >/dev/null

  # Watch from outside, as a user's open tab would, until the last check below.
  probe_dir=$(mktemp -d "$HOME/.dozo-probe.XXXXXX")
  "$here/outage-probe.sh" "https://$DOZO_DEPLOY_DOMAIN" "$probe_dir/requests" >"$probe_dir/summary" &
  probe_pid=$!
  say "host: copying api and web to serve while they are replaced"
  # Moved into place, so a `watch` already running keeps reading the file it started with.
  remote "cat >$remote_dir/bridge.sh.new && chmod 700 $remote_dir/bridge.sh.new && mv $remote_dir/bridge.sh.new $remote_dir/bridge.sh" <"$here/bridge.sh"
  bridged=$project
  bridge up "$project" || say "WARNING: deploying without a copy of every service (see above)"

  say "panel: deploying $tag (was ${previous:-nothing})"
  jq -n --arg id "$DOKPLOY_COMPOSE_ID" --arg title "dozo $tag" '{composeId: $id, title: $title}' |
    panel compose.deploy --data-binary @- >/dev/null
  panel_started=1

  # The panel queues the deployment: wait for a record newer than the last one to finish.
  local waited=0
  while :; do
    status=$(compose_json | jq -r --arg before "$before" \
      '[.deployments[]? | select(.createdAt > $before)] | max_by(.createdAt) | .status // "queued"' ||
      echo unreachable)
    case "$status" in
      done) break ;;
      error)
        # A compose file the panel refuses would fail the rollback too: put the last one back.
        [ -z "$file" ] || restore_compose "$current" ||
          say "WARNING: the panel still holds this release's compose file; a rollback may fail"
        die "the panel reports a failed deployment; read its log in the panel"
        ;;
    esac
    [ "$waited" -lt "$timeout" ] || die "the panel did not finish in ${timeout}s (last status: $status)"
    sleep 2
    waited=$((waited + 2))
  done

  bridge wait "$project" "$timeout" ||
    die "the new api or web is not healthy; the previous release keeps serving through its copy (dozo/deploy/README.md, Deploys without a gap)"
  bridged=""
  say "host: waiting for api and worker to be healthy"
  remote bash -s -- "$project" "$tag" "$timeout" "${DOZO_DEPLOY_PUBLIC_LOG:-}" <<'EOF' || die "health check on the host failed"
set -euo pipefail
project=$1 tag=$2 timeout=$3 public=${4:-}
container() {
  docker ps -q -f "label=com.docker.compose.project=$project" -f "label=com.docker.compose.service=$1" | head -1
}
services="postgres supervisor web api worker"
for service in $services; do
  waited=0
  while :; do
    id=$(container "$service")
    state=$( [ -n "$id" ] && docker inspect -f '{{.State.Status}} {{if .State.Health}}{{.State.Health.Status}}{{else}}none{{end}} {{.RestartCount}}' "$id" || echo "missing none 0")
    case "$state" in
      "running healthy "* | "running none "*) break ;;
    esac
    if [ "$waited" -ge "$timeout" ]; then
      echo "$service: $state" >&2
      # A container's last lines can hold what its users wrote: never in a log anyone can read.
      if [ -n "$public" ]; then
        echo "$service: its last log lines stay out of this public log (on the host: docker logs --tail 20 ${id:-<container>})" >&2
      elif [ -n "$id" ]; then
        docker logs --tail 20 "$id" >&2
      fi
      exit 1
    fi
    sleep 5
    waited=$((waited + 5))
  done
  echo "[deploy] host: $service $state"
done
for service in api worker web supervisor; do
  image=$(docker inspect -f '{{.Config.Image}}' "$(container "$service")")
  case "$image" in
    "dozo/app:$tag" | "dozo/supervisor:$tag") ;;
    *)
      echo "$service runs $image, not tag $tag" >&2
      exit 1
      ;;
  esac
done
docker exec "$(container api)" node -e \
  "fetch('http://127.0.0.1:3100/health').then(r=>{if(!r.ok)process.exit(1)}).catch(()=>process.exit(1))"
echo "[deploy] host: api /health ok"
# A service without a health check (supervisor, web) can look fine once and still be crash-looping.
restarts() {
  for service in $services; do
    docker inspect -f '{{.State.Status}} {{.RestartCount}}' "$(container "$service")"
  done
}
first=$(restarts)
sleep 15
if [ "$(restarts)" != "$first" ] || printf '%s\n' "$first" | grep -qv '^running '; then
  echo "a service restarted or stopped within 15s" >&2
  exit 1
fi
EOF

  local url="https://$DOZO_DEPLOY_DOMAIN/" title
  waited=0
  until title=$(curl -fsS -m 20 "$url" 2>/dev/null | grep -io '<title>[^<]*' | head -1 || true) &&
    [ -n "$title" ]; do
    [ "$waited" -lt 120 ] || die "$url does not answer with a page"
    sleep 5
    waited=$((waited + 5))
  done
  printf '%s' "$title" | grep -qi 'dozo' || die "$url has the wrong title: $title"
  say "site: $url answers, title ${title#*>}"
  # The server sends no-cache for the unhashed scripts the page runs before first paint. A CDN that
  # replaces it with its own browser cache time keeps the previous release's copy in browsers for
  # hours after a deploy, next to the new page.
  local boot="https://$DOZO_DEPLOY_DOMAIN/dozo-boot.js" cache
  cache=$(curl -fsSI -m 20 "$boot" 2>/dev/null | tr -d '\r' | sed -n 's/^cache-control: *//Ip' | head -1 || true)
  case "$cache" in
    *no-cache*) say "site: $boot keeps cache-control: $cache" ;;
    *) die "$boot is served with cache-control '${cache:-none}' instead of the server's no-cache: set the CDN's browser cache TTL to respect the server's headers" ;;
  esac
  # An MCP client finds how to authenticate from the address in the endpoint's 401: that address
  # must answer the API's JSON, not the web app's page (the proxy's routes decide which).
  local mcp="https://$DOZO_DEPLOY_DOMAIN/api/v1/dozo/mcp" challenge metadata resource
  challenge=$(curl -sS -m 20 -o /dev/null -D - -X POST "$mcp" 2>/dev/null | tr -d '\r' |
    sed -n 's/^www-authenticate: *//Ip' | head -1 || true)
  metadata=$(printf '%s' "$challenge" | sed -n 's/.*resource_metadata="\([^"]*\)".*/\1/p')
  [ -n "$metadata" ] || die "$mcp: no resource_metadata in its 401 challenge ('${challenge:-none}')"
  resource=$(curl -fsS -m 20 "$metadata" 2>/dev/null | jq -r '.resource // empty' 2>/dev/null || true)
  [ "$resource" = "$mcp" ] || die "$metadata does not answer the MCP endpoint's metadata (resource '${resource:-none}')"
  say "site: $metadata names $mcp"
  stop_probe
  ship_mark_healthy "$tag" || say "WARNING: health marker missing, the next deploy will hold deferred migrations"
  local longest warn=${DOZO_DEPLOY_OUTAGE_WARN:-5}
  longest=$(sed -n 's/^\[probe\] longest outage \([0-9.]*\)s.*/\1/p' "$probe_dir/summary")
  if awk -v seen="${longest:-0}" -v limit="$warn" 'BEGIN { exit !(seen > limit) }'; then
    say "WARNING: from outside, the app was down for ${longest}s during this deploy (more than ${warn}s)"
  fi
  [ -z "$previous" ] || [ "$previous" = "$tag" ] ||
    say "to go back: dozo/deploy/deploy.sh rollback $previous"
}

if [ "$action" = owner ]; then
  project=$(project_name)
  # -t: the prompts need a terminal. The password is read on the host and never echoed.
  ssh -t "${alive[@]}" "$DOZO_DEPLOY_SSH" "
    id=\$(docker ps -q -f label=com.docker.compose.project=$project -f label=com.docker.compose.service=api | head -1)
    [ -n \"\$id\" ] || { echo 'the api container is not running' >&2; exit 2; }
    read -r -p 'Account email: ' OWNER_EMAIL
    read -r -s -p 'Account password (at least 16 characters): ' OWNER_PASSWORD; echo
    export OWNER_EMAIL OWNER_PASSWORD
    docker exec -e OWNER_EMAIL -e OWNER_PASSWORD \"\$id\" node dist/cli/bootstrap-owner.js
  " || die "the account was not created"
  exit 0
fi

# Everything below changes the host: one run at a time, released by `finish` on any exit. A deploy
# takes it after staging and any build here, which change nothing on the host.
[ "$action" = deploy ] || lock_take "$action-$(git -C "$repo" rev-parse --short HEAD)"

if [ "$action" = rollback ]; then
  tag=$2
  remote docker image inspect "dozo/app:$tag" "dozo/supervisor:$tag" "rakazo/computer:$tag" \
    >/dev/null || die "the images of $tag are not on the host"
  run_tag "$tag"
  say "DEPLOY: PASS (rollback to $tag)"
  exit 0
fi

if [ "$action" = site ]; then
  for name in DOKPLOY_SITE_COMPOSE_ID DOZO_SITE_DOMAIN; do
    [ -n "${!name:-}" ] || die "$name is not set in $conf (dozo/deploy/README.md, Landing page)"
  done
  id=$DOKPLOY_SITE_COMPOSE_ID
  site_json() { panel "compose.one?composeId=$id"; }
  # Same rule as a deploy: the committed tree, not the working tree.
  stage=$(mktemp -d "$HOME/.dozo-site.XXXXXX")
  git -C "$repo" archive HEAD dozo/landing dozo/deploy/site.nginx.conf dozo/deploy/compose.site.yml |
    tar -x -C "$stage"
  # Version the asset addresses by content, so a cache in front cannot pair the new page with an
  # old stylesheet. Only this copy is stamped: the committed pages carry no version.
  "$here/site-assets.sh" stamp "$stage/dozo/landing"
  say "copy the landing page to the host"
  remote mkdir -p "$remote_dir/site/html" "$remote_dir/site/conf"
  rsync -az --delete --exclude=README.md "$stage/dozo/landing/" "$DOZO_DEPLOY_SSH:$remote_dir/site/html/"
  rsync -az "$stage/dozo/deploy/site.nginx.conf" "$DOZO_DEPLOY_SSH:$remote_dir/site/conf/default.conf"
  before=$(site_json | jq -r '[.deployments[]?.createdAt] | max // ""')
  sed "s#/opt/dozo/#$remote_dir/#" "$stage/dozo/deploy/compose.site.yml" |
    jq -Rs --arg id "$id" '{composeId: $id, composeFile: ., sourceType: "raw"}' |
    panel compose.update --data-binary @- >/dev/null
  jq -n --arg id "$id" '{composeId: $id, title: "dozo site"}' | panel compose.deploy --data-binary @- >/dev/null
  waited=0
  while :; do
    status=$(site_json | jq -r --arg before "$before" \
      '[.deployments[]? | select(.createdAt > $before)] | max_by(.createdAt) | .status // "queued"' ||
      echo unreachable)
    case "$status" in
      done) break ;;
      error) die "the panel reports a failed deployment; read its log in the panel" ;;
    esac
    [ "$waited" -lt "$timeout" ] || die "the panel did not finish in ${timeout}s (last status: $status)"
    sleep 3
    waited=$((waited + 3))
  done
  # The panel does not restart a container whose compose file is unchanged: load the config here.
  project=$(site_json | jq -er '.appName')
  remote bash -s -- "$project" <"$here/site-reload.sh" ||
    die "the new nginx config was not loaded (the old one is still serving)"
  url="https://$DOZO_SITE_DOMAIN/"
  waited=0
  # The body goes into a variable first. Piped straight into `grep -q`, grep left at the title,
  # curl failed writing the rest (exit 23) and pipefail made a page that answered count as down.
  until page=$(curl -fsS -m 20 "$url" 2>/dev/null) && grep -qi '<title>[^<]*dozo' <<<"$page"; do
    [ "$waited" -lt 120 ] || die "$url does not answer with the Dozo page"
    sleep 5
    waited=$((waited + 5))
  done
  "$here/site-assets.sh" verify "$stage/dozo/landing" "$url" || die "$url does not serve what was published"
  "$here/site-assets.sh" lang "$url" || die "$url does not run the published nginx config"
  say "DEPLOY: PASS (site at $url)"
  exit 0
fi

tag=$(git -C "$repo" rev-parse --short=12 HEAD)
[ -z "$(git -C "$repo" status --porcelain)" ] || say "note: uncommitted changes are not deployed"

# Under HOME: Docker Desktop cannot mount the system temporary folder.
stage=$(mktemp -d "$HOME/.dozo-deploy.XXXXXX")
say "stage and brand $tag"
DOZO_STAGE_DIR=$stage DOZO_STAGE_WORKTREE='' DOZO_STAGE_REF=$tag "$repo/dozo/docker/build.sh" stage
DOZO_STAGE_DIR=$stage "$repo/dozo/docker/build.sh" brand
# The layer and the theme come from the same commit as the tree, not from the working tree.
git -C "$repo" show "$tag:dozo/deploy/compose.deploy.yml" >"$stage/compose.deploy.yml"
git -C "$repo" show "$tag:dozo/theme/theme.json" >"$stage/theme.json"
git -C "$repo" show "$tag:dozo/deploy/compose.preview.yml" >"$stage/compose.preview.yml"
layers=(-f "$stage/src/infra/compose/docker-compose.yml" -f "$stage/compose.deploy.yml")

# Port previews get their router only when the panel sets their origin, with the host pattern
# derived from it and checked here: a pattern that takes the app's or the site's host, or every
# host on the proxy, stops the deploy before anything changes (README, Port previews).
panel_var() {
  compose_json | jq -r '.env // ""' | sed -n "s/^[[:space:]]*$1=//p" | tail -n 1 |
    sed -E "s/[[:space:]]+\$//; s/^\"(.*)\"\$/\\1/; s/^'(.*)'\$/\\1/"
}
preview_origin=$(panel_var DOZO_PORT_PREVIEW_ORIGIN)
if [ -n "$preview_origin" ]; then
  "$here/preview-router.sh" render "$stage/compose.preview.yml" "$preview_origin" \
    "$DOZO_DEPLOY_DOMAIN" ${DOZO_SITE_DOMAIN:+"$DOZO_SITE_DOMAIN"} >"$stage/compose.preview.on.yml" ||
    die "port previews: the router's host pattern was refused (above); nothing was deployed"
  layers+=(-f "$stage/compose.preview.on.yml")
  say "port previews: router for $("$here/preview-router.sh" pattern "$preview_origin")"
else
  say "port previews: off, no preview router"
fi
[ -z "$(panel_var DOZO_PORT_PREVIEW_HOST_REGEXP)" ] ||
  say "note: DOZO_PORT_PREVIEW_HOST_REGEXP in the panel is no longer read (README, Port previews)"

# An empty environment: nothing exported in this shell can end up in the file the panel stores.
merged=$stage/compose.merged.yml
env -i PATH="$PATH" HOME="$HOME" ${DOCKER_HOST:+DOCKER_HOST="$DOCKER_HOST"} \
  ${DOCKER_CONTEXT:+DOCKER_CONTEXT="$DOCKER_CONTEXT"} \
  docker compose -p dozo "${layers[@]}" config --no-interpolate >"$merged"
# Nothing may be built by the panel or published on the host.
! grep -qE '^ +(build|ports):' "$merged" || die "the merged compose file still builds or publishes a port"
# The preview router is there with a derived pattern, or not at all; never one the panel fills in.
! grep -q 'DOZO_PORT_PREVIEW_HOST_REGEXP\|@PREVIEW_HOST_PATTERN@' "$merged" ||
  die "the merged compose file leaves the preview router's host pattern open"
[ -n "$preview_origin" ] || ! grep -q 'traefik\.http\.routers\.dozo-preview\.' "$merged" ||
  die "the merged compose file has a preview router while port previews are off"

# Built here before the lock is taken, so a long build does not hold the host.
[ "$ship_mode" = host ] || ship_build "$tag"
lock_take "deploy-${tag:0:9}"
# What the panel runs now, read under the lock: an older commit never goes over a newer one.
running=$(compose_json | jq -r '.env // ""' | sed -n 's/^DOZO_IMAGE_TAG=//p') ||
  die "could not read the running release from the panel (nothing was replaced)"
ship_order_check "$running" "$tag"

if [ "$ship_mode" = host ]; then
  say "copy the branded tree to the host"
  remote mkdir -p "$remote_dir/src" "$remote_dir/theme"
  rsync -az --delete "$stage/src/" "$DOZO_DEPLOY_SSH:$remote_dir/src/"
  rsync -az "$stage/theme.json" "$DOZO_DEPLOY_SSH:$remote_dir/theme/"
fi
# The host's timers (backup, health check) run this copy; moved into place so a run in progress
# keeps reading the old file.
git -C "$repo" show "$tag:dozo/deploy/host-jobs.sh" | remote \
  "cat >$remote_dir/host-jobs.sh.new && chmod 700 $remote_dir/host-jobs.sh.new && mv $remote_dir/host-jobs.sh.new $remote_dir/host-jobs.sh"

if [ "$ship_mode" = host ]; then
  say "build the images on the host"
  build_images "$remote_dir" "$tag"
else
  ship_send "$tag"
fi

run_tag "$tag" "$merged"

# The release is healthy: drop old image tags on the host (image-prune.sh), still under the lock.
# Reached only when run_tag succeeded; a failed release exits before this line.
ship_prune_host "$tag" "${previous:-$tag}"

say "DEPLOY: PASS ($tag at https://$DOZO_DEPLOY_DOMAIN/)"

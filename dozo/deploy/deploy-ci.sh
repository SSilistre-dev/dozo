#!/usr/bin/env bash
# The deploy that .github/workflows/dozo-deploy.yml runs with nobody at a terminal. Not a second
# deploy path: `run` calls deploy.sh as a person would, then does what the person did by eye, a
# look at the live app from outside and the way back when the release is not healthy.
#   setup    writes what deploy.sh reads, each file 0600: the settings file, the SSH key and the
#            host's pinned key in $DOZO_CI_DIR (default $RUNNER_TEMP/dozo-deploy), and an ssh alias
#            in ~/.ssh/config. Input is the environment, under the names of dozo/deploy/README.md,
#            Automatic deploy; no value is printed or passed as an argument.
#   run      a look at the live app from outside (outage-probe.sh, DOZO_CI_LOOK_SECONDS, default
#            30), deploy.sh (which tries a failed image build here once more, as setup asks it
#            to), and the same look again. An app that does not answer before stops
#            the run with nothing deployed. When the panel started the release and deploy.sh or
#            the look after it fails, it runs `deploy.sh rollback <the tag that ran before>`; the
#            run fails whatever the rollback did. Needs no secret in its environment.
#   site     the landing page (.github/workflows/dozo-site-deploy.yml): a look at the live page,
#            then `deploy.sh site`, which checks the published page itself. A page that does not
#            answer before stops the run with nothing deployed. When deploy.sh fails after it began
#            copying the page to the host, `deploy.sh site` of the commit before (the first parent,
#            main before this commit) publishes that one again; the run fails whatever it did.
#   cleanup  removes what setup, run and site wrote.
# Last line of `run` and `site`: DEPLOY-CI: PASS|FAIL (...). Exit 0 pass, 2 failure, 64 usage.
set -Eeuo pipefail
export LC_ALL=C

here=$(cd "$(dirname "$0")" && pwd)
repo=$(cd "$here/../.." && pwd)
dir=${DOZO_CI_DIR:-${RUNNER_TEMP:+$RUNNER_TEMP/dozo-deploy}}
alias=dozo-production
marker="# written by dozo/deploy/deploy-ci.sh"
actions=${GITHUB_ACTIONS:-}

say() { printf '[deploy-ci] %s\n' "$*"; }
die() {
  printf '[deploy-ci] FAIL: %s\n' "$*" >&2
  [ "$actions" != true ] || printf '::error title=dozo-deploy::%s\n' "$*"
  exit 2
}

setup() {
  local ssh=${DOZO_DEPLOY_SSH:-} port=${DOZO_DEPLOY_SSH_PORT:-22} url=${DOKPLOY_URL:-} user host panel name value
  # ponytail: no IPv6 literal as the host (a colon is read as a mistyped port); allow brackets if one is ever needed.
  [[ $ssh =~ ^[^@[:space:]]+@[^@:[:space:]]+$ ]] ||
    die "DOZO_DEPLOY_SSH must be <user>@<host> (a port goes in DOZO_DEPLOY_SSH_PORT; an ssh alias of your own machine does not exist here)"
  user=${ssh%@*} host=${ssh#*@}
  [[ $port =~ ^[0-9]+$ ]] || die "DOZO_DEPLOY_SSH_PORT must be a number"
  # https only: the panel's API key travels to this address from a shared runner.
  [[ $url =~ ^https://[^/[:space:]]+$ ]] || die "DOKPLOY_URL must be https://<panel host>, with no path and no trailing slash"
  [[ ${DOZO_DEPLOY_DOMAIN:-} =~ ^[A-Za-z0-9.-]+$ ]] || die "DOZO_DEPLOY_DOMAIN must be a host name, like dozo.example"
  [ -n "${DOZO_DEPLOY_KNOWN_HOSTS:-}" ] || die "DOZO_DEPLOY_KNOWN_HOSTS is empty: the host's key is never taken on trust"
  [ ! -e "$HOME/.ssh/config" ] || die "$HOME/.ssh/config exists: setup is for a runner's empty home and overwrites nothing"
  if [ "$actions" = true ]; then
    # GitHub masks each secret whole. ssh and curl name the host alone when they fail, and ssh
    # the address it resolved to.
    panel=${url#https://}
    panel=${panel%%:*}
    printf '::add-mask::%s\n' "$host" "$panel"
    { getent ahosts "$host" "$panel" 2>/dev/null || true; } | awk '{ print "::add-mask::" $1 }' | sort -u
  fi

  umask 077
  mkdir -p "$dir" "$HOME/.ssh"
  printf '%s\n' "$DOZO_DEPLOY_SSH_KEY" | tr -d '\r' >"$dir/key"
  ssh-keygen -y -P '' -f "$dir/key" >/dev/null 2>&1 || {
    rm -f "$dir/key"
    die "DOZO_DEPLOY_SSH_KEY is not a private key, or it has a passphrase"
  }
  printf '%s\n' "$DOZO_DEPLOY_KNOWN_HOSTS" | tr -d '\r' >"$dir/known_hosts"
  # deploy.sh calls plain `ssh` and `rsync`, so the alias is the one place that can pin the key.
  cat >"$HOME/.ssh/config" <<EOF
$marker
Host $alias
  HostName $host
  User $user
  Port $port
  IdentityFile "$dir/key"
  IdentitiesOnly yes
  BatchMode yes
  StrictHostKeyChecking yes
  UserKnownHostsFile "$dir/known_hosts"
  GlobalKnownHostsFile /dev/null
EOF
  # Shell variables in a file deploy.sh sources, not the environment: no child process inherits them.
  {
    printf 'DOZO_DEPLOY_SSH=%s\n' "$alias"
    for name in DOZO_DEPLOY_DOMAIN DOKPLOY_URL DOKPLOY_COMPOSE_ID DOKPLOY_SITE_COMPOSE_ID DOKPLOY_API_KEY \
      DOZO_DEPLOY_DIR DOZO_DEPLOY_TIMEOUT DOZO_DEPLOY_BUILD DOZO_SITE_DOMAIN; do
      value=${!name:-}
      value=${value//[$'\r\n']/}
      [ -z "$value" ] || printf '%s=%q\n' "$name" "$value"
    done
    # Anyone can read the run's log: deploy.sh leaves the host's container logs out of it.
    echo DOZO_DEPLOY_PUBLIC_LOG=1
    # The gate built this commit minutes ago, so a build that fails here is unlikely to be the
    # commit's fault, and nobody is there to run it again: deploy.sh tries it a second time.
    echo DOZO_DEPLOY_BUILD_RETRY=1
  } >"$dir/deploy.conf"
  say "settings, key and pinned host key written; ssh alias $alias"
}

# look <domain>: the app from outside, as outage-probe.sh sees it, for DOZO_CI_LOOK_SECONDS (default
# 30) and until each of its four targets (API, page, live stream, device socket) has two answers.
# A target is down when its last two requests failed: one lost request never is. Fails with the
# reason in $look_down.
look_down=""
look() {
  local raw=$dir/probe.raw out=$dir/probe.out pid ticks=0
  # Emptied here, not only by the probe: the wait below must never count an earlier look's answers.
  : >"$raw"
  "$here/outage-probe.sh" "https://$1" "$raw" >"$out" &
  pid=$!
  sleep "${DOZO_CI_LOOK_SECONDS:-30}"
  # A request may take the probe's ten seconds, and two are needed: at most 40 seconds more.
  until [ "$(cut -d' ' -f1 "$raw" | sort | uniq -c | awk '$1 >= 2' | wc -l)" -ge 4 ] || [ "$ticks" -ge 200 ]; do
    sleep 0.2
    ticks=$((ticks + 1))
  done
  kill "$pid" 2>/dev/null || true
  wait "$pid" 2>/dev/null || true
  sed 's/^/[deploy-ci] /' "$out"
  look_down=$(awk '{ n[$1]++; before[$1] = last[$1]; last[$1] = $3; code[$1] = $4 }
    END {
      for (t in n) {
        if (n[t] >= 2) twice++
        if (n[t] >= 2 && last[t] != "up" && before[t] != "up") printf "%s answers %s, ", t, code[t]
      }
      if (twice < 4) printf "%d of 4 targets answered twice, ", twice
    }' "$raw")
  look_down=${look_down%, }
  [ -z "$look_down" ]
}

# verdict PASS|FAIL <text>: the last line, also in the run's summary; a failure is an annotation
# too. Ends the run: nothing may follow a verdict.
verdict() {
  local line="DEPLOY-CI: $1 ($2)"
  [ "$1" = PASS ] || [ "$actions" != true ] || printf '::error title=dozo-deploy::%s\n' "$line"
  [ -z "${GITHUB_STEP_SUMMARY:-}" ] || printf '%s\n' "$line" >>"$GITHUB_STEP_SUMMARY"
  echo "$line"
  [ "$1" != PASS ] || exit 0
  exit 2
}

run() {
  local conf=$dir/deploy.conf log=$dir/deploy.log tag domain previous rc=0 why="" back retried=""
  [ -r "$conf" ] || die "no settings at $conf: run setup first"
  tag=$(git -C "$repo" rev-parse --short=12 HEAD)
  # shellcheck source=/dev/null
  domain=$(. "$conf" && printf '%s' "$DOZO_DEPLOY_DOMAIN")
  export DOZO_DEPLOY_CONF=$conf

  # Before anything changes. When the app cannot be seen from here now (it is down, or a CDN turns
  # this runner away), the look after the deploy would fail whatever the release did, and a healthy
  # release would be rolled back for it.
  look "$domain" ||
    verdict FAIL "$tag: the live app does not answer from this runner before the deploy ($look_down), so a release could not be checked afterwards; nothing was deployed"

  "$here/deploy.sh" deploy 2>&1 | tee "$log" || rc=$?
  # deploy.sh prints this line as it starts the panel's deployment, with the tag the panel ran
  # until then: before it nothing on the host was replaced, after it there is a release to undo.
  previous=$(sed -n "s/^\[deploy\] panel: deploying $tag (was \([0-9a-f]\{12\}\))\$/\1/p" "$log" | tail -n 1)
  if [ "$rc" -ne 0 ]; then
    why="deploy.sh failed (exit $rc)"
  elif ! grep -qxF "[deploy] DEPLOY: PASS ($tag at https://$domain/)" "$log"; then
    why="deploy.sh did not report $tag live"
  elif ! look "$domain"; then
    why="not answering from outside after the deploy: $look_down"
  fi
  # A release that is live after a build that failed once still says so where a person looks:
  # a failure nobody reads the cause of comes back.
  ! grep -qxF "[deploy] the image build failed, trying once more (DOZO_DEPLOY_BUILD_RETRY=1)" "$log" ||
    retried="; the image build failed once and passed on its second try, the log has the first try's output"
  [ -n "$why" ] || verdict PASS "$tag live at https://$domain/${previous:+, was $previous}$retried"

  if ! grep -q "^\[deploy\] panel: deploying $tag (was " "$log"; then
    back="the panel was not started, so nothing was replaced and nothing is rolled back"
  elif [ -z "$previous" ] || [ "$previous" = "$tag" ]; then
    back="no other release ran before it, so there is nothing to roll back to"
  elif "$here/deploy.sh" rollback "$previous" 2>&1 | tee -a "$log"; then
    back="ROLLED BACK to $previous; a rollback does not undo a database migration"
  else
    back="ROLLBACK to $previous FAILED: the host needs a person now"
  fi
  verdict FAIL "$tag: $why; $back"
}

# page_up <domain>: the landing page answers with its title, once within DOZO_CI_LOOK_SECONDS (default 30).
page_up() {
  local page waited=0
  until page=$(curl -fsS -m 20 "https://$1/" 2>/dev/null) && grep -qi '<title>[^<]*dozo' <<<"$page"; do
    [ "$waited" -lt "${DOZO_CI_LOOK_SECONDS:-30}" ] || return 1
    sleep 5
    waited=$((waited + 5))
  done
}

site() {
  local conf=$dir/deploy.conf log=$dir/site.log tag domain previous rc=0 why back
  [ -r "$conf" ] || die "no settings at $conf: run setup first"
  tag=$(git -C "$repo" rev-parse --short=12 HEAD)
  # ponytail: the first parent is main before this commit for a merge (main takes merge commits
  # only); a push of several commits or a skipped earlier run makes it a page that never ran.
  # Record the published commit on the host if that starts to happen.
  previous=$(git -C "$repo" rev-parse --short=12 HEAD^ 2>/dev/null || true)
  # shellcheck source=/dev/null
  domain=$(. "$conf" && printf '%s' "${DOZO_SITE_DOMAIN:-}")
  [ -n "$domain" ] || die "DOZO_SITE_DOMAIN is not set"
  export DOZO_DEPLOY_CONF=$conf

  # As for the app: a page that cannot be seen from here now could not be checked afterwards.
  page_up "$domain" ||
    verdict FAIL "$tag: the landing page does not answer from this runner before the deploy, so it could not be checked afterwards; nothing was deployed"

  "$here/deploy.sh" site 2>&1 | tee "$log" || rc=$?
  if [ "$rc" -ne 0 ]; then
    why="deploy.sh site failed (exit $rc)"
  elif ! grep -qxF "[deploy] DEPLOY: PASS (site at https://$domain/)" "$log"; then
    why="deploy.sh site did not report the page live"
  else
    verdict PASS "landing page of $tag live at https://$domain/"
  fi

  # The copy to the host is the first change there; before it nothing needs undoing.
  if ! grep -qxF "[deploy] copy the landing page to the host" "$log"; then
    back="nothing was copied to the host, so nothing is rolled back"
  elif [ -z "$previous" ]; then
    back="no commit before it is here, so there is nothing to roll back to"
  else
    rm -rf "$dir/previous"
    if git -C "$repo" worktree add -q --detach "$dir/previous" "$previous" &&
      "$dir/previous/dozo/deploy/deploy.sh" site 2>&1 | tee -a "$log"; then
      back="ROLLED BACK to the landing page of $previous"
    else
      back="ROLLBACK to the landing page of $previous FAILED: the site needs a person now"
    fi
    git -C "$repo" worktree remove --force "$dir/previous" 2>/dev/null || rm -rf "$dir/previous"
  fi
  verdict FAIL "$tag: $why; $back"
}

cleanup() {
  # By name, never the folder whole: DOZO_CI_DIR may be a folder that holds other things.
  rm -f "$dir/key" "$dir/known_hosts" "$dir/deploy.conf" "$dir/deploy.log" "$dir/site.log" "$dir/probe.raw" "$dir/probe.out"
  rmdir "$dir" 2>/dev/null || true
  if [ -f "$HOME/.ssh/config" ] && [ "$(head -n 1 "$HOME/.ssh/config")" = "$marker" ]; then
    rm -f "$HOME/.ssh/config"
  fi
}

# shellcheck disable=SC2015 # usage is printed when the count or the action is wrong, as intended
[ $# -eq 1 ] && case $1 in setup | run | site | cleanup) true ;; *) false ;; esac || {
  echo "usage: deploy-ci.sh setup | run | site | cleanup" >&2
  exit 64
}
[ -n "$dir" ] || die "set DOZO_CI_DIR (a runner sets RUNNER_TEMP)"
"$1"

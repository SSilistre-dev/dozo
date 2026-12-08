#!/usr/bin/env bash
# Renews the distribution certificate the iOS release signs with (.github/workflows/dozo-ios-cert.yml),
# with no person and no Mac. dozo/mobile/README.md, Release, iOS: the certificate.
#   check          Reads the certificate in DOZO_IOS_DIST_CERT_P12. With more than the window (75
#                  days) left it does nothing; inside it, it renews.
#   dry-run        Everything a renewal needs, tried, then stops before Apple is asked for a
#                  certificate: the .p12 opens and its certificate chains to Apple's root, the token
#                  writes and removes a probe secret in the environment, App Store Connect lists the
#                  team's distribution certificates, a key and a CSR are made. Nothing is replaced.
#   renew          Renews now, whatever the date: a .p12 that no longer opens, a key that leaked.
#   confirm <sha1> On macOS, after a renewal: the release's own setup step (release-ci.sh) imports
#                  the stored secrets, and the keychain's certificate must be the one just made.
# A renewal: a private key and a CSR made here, a new certificate of the current one's type from
# the App Store Connect API, a .p12 with a fresh random password in the format macOS's keychain
# imports, checked (it opens, the key is the certificate's, it outlives the window, it chains to
# Apple's root through the WWDR intermediate it names), then DOZO_IOS_DIST_CERT_P12 and
# DOZO_IOS_DIST_CERT_PASSWORD replaced in the environment through `gh secret set` (a sealed box).
# A certificate made here that was not stored is revoked again. The old one is never revoked: it
# expires within the window, so it holds no slot of the team's limit when the next renewal comes.
# Environment: DOZO_IOS_DIST_CERT_P12, DOZO_IOS_DIST_CERT_PASSWORD, DOZO_ASC_KEY_ID,
# DOZO_ASC_ISSUER_ID, DOZO_ASC_KEY_P8 (the .p8's text or base64), GH_TOKEN (a classic token with
# the repo scope: it writes the environment's secrets), GITHUB_REPOSITORY. confirm also needs
# DOZO_APPLE_TEAM_ID. DOZO_IOS_CERT_WINDOW_DAYS: the window (75: at least two monthly runs fall in it).
# For the tests only: DOZO_IOS_CERT_ASC (a command instead of `node ios-release.mjs`) and
# DOZO_IOS_CERT_CA_DIR (root.pem and wwdr.pem instead of Apple's).
# No key, password or .p12 is printed; they live in a private scratch directory removed on exit.
# Last line: IOS-CERT: PASS|NOTHING TO DO|FAIL (...). Exit 0, 2 failure, 64 usage.
set -uo pipefail
export LC_ALL=C

here=$(cd "$(dirname "$0")" && pwd)
environment=mobile-release
window=${DOZO_IOS_CERT_WINDOW_DAYS:-75}
# Apple Root CA (www.apple.com/certificateauthority), SHA-256 of its DER file.
apple_root_sha256=B0B1730ECBC7FF4505142C49F1295E6EDA6BCAED7E2C68C5BE91B5A11001F024
actions=${GITHUB_ACTIONS:-}
work=""
said=0
# A certificate Apple made in this run, revoked when the run ends before it was stored.
made_id="" stored=0

say() { printf '[ios-cert] %s\n' "$*"; }
out() { [ -z "${GITHUB_OUTPUT:-}" ] || printf '%s\n' "$1" >>"$GITHUB_OUTPUT"; }

# The last line, also in the run's summary; a failure is an annotation too. Ends the run.
verdict() {
  local line="IOS-CERT: $1 ($2)"
  said=1
  [ "$1" != FAIL ] || [ "$actions" != true ] || printf '::error title=dozo-ios-cert::%s\n' "$line"
  [ -z "${GITHUB_STEP_SUMMARY:-}" ] || printf '%s\n' "$line" >>"$GITHUB_STEP_SUMMARY"
  echo "$line"
  [ "$1" = FAIL ] && exit 2
  exit 0
}

# fail <text>: a certificate made here and not stored is revoked first, and the verdict says so.
fail() {
  local text=$1
  if [ -n "$made_id" ] && [ "$stored" = 0 ]; then
    if asc revoke "$made_id" >/dev/null; then text="$text; the certificate this run made was revoked again"
    else text="$text; the certificate this run made could not be revoked: revoke the newest distribution certificate in the developer portal"; fi
    made_id=""
  fi
  verdict FAIL "$text"
}

on_exit() {
  local rc=$?
  # In a subshell: the verdict's exit must not skip the wiping below.
  [ "$said" = 1 ] || { (fail "stopped unexpectedly (exit $rc)"); rc=2; }
  if [ -n "$work" ]; then
    [ ! -d "$work/ci" ] || DOZO_CI_DIR=$work/ci "$here/release-ci.sh" cleanup >/dev/null 2>&1
    find "$work" -type f -exec shred -u {} + 2>/dev/null
    rm -rf "$work"
  fi
  exit "$rc"
}

asc() {
  if [ -n "${DOZO_IOS_CERT_ASC:-}" ]; then DOZO_ASC_KEY_P8="$work/AuthKey.p8" "$DOZO_IOS_CERT_ASC" "$@"
  else DOZO_ASC_KEY_P8="$work/AuthKey.p8" node "$here/ios-release.mjs" "$@"; fi
}

# secret_set <name> <file>: the file's content into the environment's secret.
secret_set() { gh secret set "$1" --env "$environment" --repo "$GITHUB_REPOSITORY" <"$2" >/dev/null; }

end_of() { openssl x509 -in "$1" -noout -enddate | cut -d= -f2; }
day_of() { date -u -d "$1" +%F; }

# The certificate in the secret, as $work/current.pem. 1 when the .p12 does not open.
read_current() {
  [ -n "${DOZO_IOS_DIST_CERT_P12:-}" ] && [ -n "${DOZO_IOS_DIST_CERT_PASSWORD:-}" ] ||
    fail "DOZO_IOS_DIST_CERT_P12 or DOZO_IOS_DIST_CERT_PASSWORD is empty: the job must name the environment $environment; nothing was changed"
  printf '%s' "$DOZO_IOS_DIST_CERT_P12" | tr -d ' \r\n' | base64 --decode >"$work/current.p12" 2>/dev/null
  # A .p12 macOS exported may use RC2, which OpenSSL 3 reads only with its legacy provider.
  for legacy in "" -legacy; do
    # shellcheck disable=SC2086 # no option, or one
    openssl pkcs12 $legacy -in "$work/current.p12" -passin env:DOZO_IOS_DIST_CERT_PASSWORD -nokeys -clcerts \
      -out "$work/current.pem" 2>/dev/null && openssl x509 -in "$work/current.pem" -noout 2>/dev/null && return 0
  done
  return 1
}

# The ASC key as a file of this run's own (the .p8 file's text or its base64).
write_key() {
  [[ ${DOZO_ASC_KEY_ID:-} =~ ^[A-Z0-9]{10}$ ]] || fail "DOZO_ASC_KEY_ID is not a 10-character key id"
  [[ ${DOZO_ASC_ISSUER_ID:-} =~ ^[0-9a-fA-F-]{36}$ ]] || fail "DOZO_ASC_ISSUER_ID is not an issuer id (a UUID)"
  case ${DOZO_ASC_KEY_P8:-} in
    -----BEGIN*) printf '%s\n' "$DOZO_ASC_KEY_P8" | tr -d '\r' >"$work/AuthKey.p8" ;;
    *) printf '%s' "${DOZO_ASC_KEY_P8:-}" | tr -d ' \r\n' | base64 --decode >"$work/AuthKey.p8" 2>/dev/null ;;
  esac
  [ "$(head -c 27 "$work/AuthKey.p8")" = "-----BEGIN PRIVATE KEY-----" ] || fail "DOZO_ASC_KEY_P8 is neither a .p8 file's text nor its base64"
}

# chains <cert.pem>: to Apple's root (pinned) through the intermediate the certificate names.
chains() {
  local url
  if [ -n "${DOZO_IOS_CERT_CA_DIR:-}" ]; then
    cp "$DOZO_IOS_CERT_CA_DIR/root.pem" "$DOZO_IOS_CERT_CA_DIR/wwdr.pem" "$work/"
  else
    curl --proto '=https' -fsSL -o "$work/root.der" https://www.apple.com/appleca/AppleIncRootCertificate.cer ||
      return 1
    [ "$(sha256sum "$work/root.der" | cut -c1-64 | tr a-f A-F)" = "$apple_root_sha256" ] || return 1
    url=$(openssl x509 -in "$1" -noout -ext authorityInfoAccess | sed -n 's/^ *CA Issuers - URI://p' | head -n 1)
    [[ $url =~ ^https?://certs\.apple\.com/[A-Za-z0-9._-]+$ ]] || return 1
    curl --proto '=http,https' -fsSL -o "$work/wwdr.der" "$url" &&
      openssl x509 -inform DER -in "$work/root.der" -out "$work/root.pem" &&
      openssl x509 -inform DER -in "$work/wwdr.der" -out "$work/wwdr.pem" || return 1
  fi
  # -ignore_critical: Apple marks its own certificate-type extension critical, which OpenSSL does
  # not know; the signatures and dates are still checked.
  [ "$(openssl verify -ignore_critical -CAfile "$work/root.pem" -untrusted "$work/wwdr.pem" "$1" 2>/dev/null)" = "$1: OK" ]
}

# Everything before Apple is asked for a certificate, the same in dry-run and renew.
preflight() {
  [ -n "${GH_TOKEN:-}" ] || fail "GH_TOKEN is empty: the step must pass DOZO_SYNC_TOKEN; nothing was changed"
  [ -n "${GITHUB_REPOSITORY:-}" ] || fail "GITHUB_REPOSITORY is not set"
  printf 'probe' >"$work/probe"
  secret_set DOZO_IOS_CERT_PROBE "$work/probe" &&
    gh secret delete DOZO_IOS_CERT_PROBE --env "$environment" --repo "$GITHUB_REPOSITORY" >/dev/null ||
    fail "the token cannot write the secrets of the environment $environment: DOZO_SYNC_TOKEN must be a classic token with the repo scope of a collaborator on the repository; nothing was changed"
  write_key
  team=$(asc certificates) || fail "App Store Connect did not list the distribution certificates (the line above says why); nothing was changed"
  count=$(grep -c . <<<"$team")
  (umask 077 && openssl req -new -newkey rsa:2048 -nodes -subj "/CN=iOS release" -keyout "$work/key.pem" -out "$work/csr.pem" 2>/dev/null) ||
    fail "openssl made no key and CSR"
}

check() {
  local mode=$1 current="" serial="" end="" listed=no
  if read_current; then
    serial=$(openssl x509 -in "$work/current.pem" -noout -serial | cut -d= -f2)
    end=$(day_of "$(end_of "$work/current.pem")")
    if [ "$mode" = check ] && openssl x509 -in "$work/current.pem" -noout -checkend $((window * 86400)) >/dev/null; then
      verdict "NOTHING TO DO" "the distribution certificate lasts until $end; it is renewed in its last $window days"
    fi
    current="the current certificate (until $end)"
  else
    [ "$mode" = renew ] || fail "DOZO_IOS_DIST_CERT_PASSWORD does not open DOZO_IOS_DIST_CERT_P12, so the release cannot sign: run this workflow with mode renew"
    current="the .p12 that did not open"
  fi
  preflight
  awk -F '\t' -v s="${serial#"${serial%%[!0]*}"}" 's != "" && $2 == s { found = 1 } END { exit !found }' <<<"$team" && listed=yes
  if [ "$mode" = dry-run ]; then
    chains "$work/current.pem" || fail "dry run: the current certificate does not chain to Apple's root through its WWDR intermediate"
    openssl x509 -in "$work/current.pem" -noout -checkend $((window * 86400)) >/dev/null && when="renews in its last $window days" || when="renews now"
    verdict PASS "dry run: the .p12 opens and its certificate (until $end) chains to Apple's root and $when; the token wrote and removed a probe secret in $environment; App Store Connect lists $count distribution certificates, the current one among them: $listed; a key and CSR were made; stopped before creating a certificate"
  fi
  renew "$serial" "$current"
}

renew() {
  local serial=$1 current=$2 made new_serial new_end sha1 pass
  made=$(asc certificate "${serial:--}" "$work/csr.pem" "$work/new.der") ||
    fail "App Store Connect made no certificate (the line above says why; a team at its limit of distribution certificates gets 409: revoke one nobody uses in the developer portal, then run with mode renew); no secret was replaced"
  made_id=${made%%$'\t'*} new_serial=${made#*$'\t'}
  say "App Store Connect made a distribution certificate ($count were listed before)"
  openssl x509 -inform DER -in "$work/new.der" -out "$work/new.pem" 2>/dev/null || fail "App Store Connect sent no certificate"
  pass=$(openssl rand -hex 24)
  [ "$actions" != true ] || printf '::add-mask::%s\n' "$pass"
  printf '%s' "$pass" >"$work/password"
  # 3DES and a SHA-1 MAC: what macOS's `security import` reads (OpenSSL 3's AES default it may not).
  NEW_P12_PASSWORD=$pass openssl pkcs12 -export -inkey "$work/key.pem" -in "$work/new.pem" -name "iOS distribution" \
    -certpbe PBE-SHA1-3DES -keypbe PBE-SHA1-3DES -macalg sha1 -passout env:NEW_P12_PASSWORD -out "$work/new.p12" 2>/dev/null ||
    fail "openssl made no .p12"

  # The .p12 as the release will read it.
  NEW_P12_PASSWORD=$pass openssl pkcs12 -in "$work/new.p12" -passin env:NEW_P12_PASSWORD -nodes -out "$work/check.pem" 2>/dev/null ||
    fail "the new .p12 does not open with its password"
  [ "$(openssl x509 -in "$work/check.pem" -noout -pubkey)" = "$(openssl pkey -in "$work/check.pem" -pubout 2>/dev/null)" ] ||
    fail "the key in the new .p12 is not the certificate's"
  [ "$(openssl x509 -in "$work/check.pem" -noout -serial | cut -d= -f2 | sed 's/^0*//')" = "$new_serial" ] ||
    fail "the new .p12 holds another certificate than the one App Store Connect made"
  openssl x509 -in "$work/check.pem" -noout -subject | grep -q 'Distribution' ||
    fail "the new certificate's name has no \"Distribution\", which the release looks it up by"
  openssl x509 -in "$work/check.pem" -noout -checkend $((window * 86400)) >/dev/null ||
    fail "the new certificate ends within $window days, so the next run would renew it again"
  chains "$work/check.pem" || fail "the new certificate does not chain to Apple's root through its WWDR intermediate"
  new_end=$(day_of "$(end_of "$work/check.pem")")
  sha1=$(openssl x509 -in "$work/check.pem" -noout -fingerprint -sha1 | cut -d= -f2 | tr -d :)

  openssl base64 -A -in "$work/new.p12" -out "$work/new.b64"
  secret_set DOZO_IOS_DIST_CERT_P12 "$work/new.b64" || fail "DOZO_IOS_DIST_CERT_P12 could not be written (if GitHub stored it anyway, the release cannot sign: run this workflow with mode renew)"
  stored=1
  # The two secrets only work together: the second write is tried again before giving up.
  for wait in 1 3 0; do
    secret_set DOZO_IOS_DIST_CERT_PASSWORD "$work/password" && break
    [ "$wait" != 0 ] || verdict FAIL "DOZO_IOS_DIST_CERT_P12 holds the new certificate, but DOZO_IOS_DIST_CERT_PASSWORD could not be written, so the release cannot sign: run this workflow with mode renew"
    sleep "$wait"
  done
  out renewed=true
  out "sha1=$sha1"
  verdict PASS "renewed: a new distribution certificate, valid until $new_end, is in DOZO_IOS_DIST_CERT_P12 with a new password; $current is left to expire, not revoked; the next iOS release makes its profiles with the new one"
}

# After a renewal, on macOS: the release's own setup with the stored secrets.
confirm() {
  local got
  [[ $1 =~ ^[0-9A-F]{40}$ ]] || { echo "usage: ios-cert.sh confirm <SHA-1 of the new certificate>" >&2; said=1; exit 64; }
  DOZO_CI_DIR=$work/ci "$here/release-ci.sh" setup ||
    fail "the release's setup step refuses the stored secrets (the line above says why): the next release would fail the same way: run this workflow with mode renew"
  got=$(security find-certificate -a -c Distribution -Z "$work/ci/signing.keychain-db" | sed -n 's/^SHA-1 hash: //p')
  [ "$got" = "$1" ] || fail "the stored .p12 does not hold the certificate this run made"
  verdict PASS "the release's setup step imported the stored secrets: the new certificate is a valid signing identity"
}

case "${1:-} $#" in
  "check 1" | "dry-run 1" | "renew 1" | "confirm 2") ;;
  *) echo "usage: ios-cert.sh check | dry-run | renew | confirm <sha1>" >&2; exit 64 ;;
esac
[[ $window =~ ^[1-9][0-9]*$ ]] || { echo "DOZO_IOS_CERT_WINDOW_DAYS is not a number of days" >&2; exit 64; }
trap on_exit EXIT
work=$(umask 077 && mktemp -d "${RUNNER_TEMP:-${TMPDIR:-/tmp}}/dozo-ios-cert.XXXXXX") || { said=1; echo "IOS-CERT: FAIL (no scratch directory)"; exit 2; }
if [ "$1" = confirm ]; then confirm "$2"; else check "$1"; fi

#!/usr/bin/env bash
# Offline checks of the certificate renewal (ios-cert.sh and .github/workflows/dozo-ios-cert.yml).
# A made-up root and WWDR intermediate stand in for Apple's; App Store Connect is a stub that signs
# the CSR with that intermediate (ios-release.test.mjs covers the real requests); gh is a stub that
# keeps what it is given; real openssl everywhere else. confirm runs with stubs for release-ci.sh
# and macOS's security. No Apple account, no network, no Mac. Run by `gate.sh olc`.
# Usage: ios-cert.test.sh. Exit 0 all pass, 1 a case failed (each is printed).
set -uo pipefail

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
WORKFLOW="$HERE/../../.github/workflows/dozo-ios-cert.yml"
WORK=$(mktemp -d "${TMPDIR:-/tmp}/dozo-ios-cert-test.XXXXXX")
FAILED=0
bad() { FAILED=1; echo "[ios-cert.test] FAIL: $*"; }
trap 'rm -rf "$WORK"' EXIT
T=$WORK CA=$WORK/ca
mkdir -p "$CA" "$T/bin" "$T/secrets" "$T/tmp"

ssl() { openssl "$@" 2>/dev/null; }
printf 'basicConstraints=critical,CA:TRUE\nkeyUsage=critical,keyCertSign,cRLSign\n' >"$CA/ca.ext"
# Apple's certificate-type extension, critical, as on a real distribution certificate.
printf '1.2.840.113635.100.6.1.4=critical,DER:0500\n' >"$CA/apple.ext"
# One key for the root, the intermediate and the current certificate (each one costs time); the rogue CA has its own.
ssl genpkey -algorithm RSA -pkeyopt rsa_keygen_bits:2048 -out "$CA/root.key"
ssl genpkey -algorithm RSA -pkeyopt rsa_keygen_bits:2048 -out "$CA/rogue.key"
cp "$CA/root.key" "$CA/wwdr.key"; cp "$CA/root.key" "$T/old.key"
ssl req -x509 -key "$CA/root.key" -subj "/CN=Test Root" -days 3650 -out "$CA/root.pem" \
  -addext basicConstraints=critical,CA:TRUE -addext keyUsage=critical,keyCertSign,cRLSign
for ca in wwdr rogue; do
  ssl req -new -key "$CA/$ca.key" -subj "/CN=Test $ca" -out "$CA/$ca.csr"
  if [ $ca = wwdr ]; then ssl x509 -req -in "$CA/$ca.csr" -CA "$CA/root.pem" -CAkey "$CA/root.key" -set_serial 2 -days 3650 -extfile "$CA/ca.ext" -out "$CA/$ca.pem"
  else ssl req -x509 -key "$CA/$ca.key" -subj "/CN=Test rogue" -days 3650 -out "$CA/$ca.pem"; fi
done
# current <days> <password> [serial]: DOZO_IOS_DIST_CERT_P12 holding a certificate that ends in <days>.
current() {
  ssl req -new -key "$T/old.key" -subj "/CN=Apple Distribution: Test (ABCDE12345)" -out "$T/old.csr"
  ssl x509 -req -in "$T/old.csr" -CA "$CA/wwdr.pem" -CAkey "$CA/wwdr.key" -set_serial "0x${3:-0AAA}" -days "$1" -out "$T/old.pem"
  P=$2 ssl pkcs12 -export -inkey "$T/old.key" -in "$T/old.pem" -passout env:P -out "$T/old.p12"
  DOZO_IOS_DIST_CERT_P12=$(base64 -w0 "$T/old.p12")
}

# App Store Connect: the team's certificates, a new one signed by the intermediate ($T/asc.rogue:
# by a CA that is not Apple's; $T/asc.refuse: 409), revoking. It needs the key as a file.
cat >"$T/bin/asc" <<STUB
#!/usr/bin/env bash
echo "\$*" >>"$T/asc.calls"
[ "\$(head -c 27 "\$DOZO_ASC_KEY_P8")" = "-----BEGIN PRIVATE KEY-----" ] || { echo "no key file" >&2; exit 2; }
case \$1 in
  certificates) printf 'C-old\tAAA\tDISTRIBUTION\t2027-01-01\nC-other\tBBB\tDISTRIBUTION\t2027-06-01\n' ;;
  certificate)
    [ ! -f "$T/asc.refuse" ] || { echo "[ios-release] FAILED: POST /v1/certificates failed with 409" >&2; exit 2; }
    ca=wwdr; [ ! -f "$T/asc.rogue" ] || ca=rogue
    openssl x509 -req -in "\$3" -CA "$CA/\$ca.pem" -CAkey "$CA/\$ca.key" -set_serial 0x05EED -days 365 \
      -subj "/CN=iPhone Distribution: Test (ABCDE12345)" -extfile "$CA/apple.ext" -outform DER -out "\$4" 2>/dev/null
    printf 'C-new\t5EED\n' ;;
  revoke) ;;
  *) exit 64 ;;
esac
STUB
# gh: secrets go to $T/secrets/<name>; $T/gh.refuse.<name> refuses one.
cat >"$T/bin/gh" <<STUB
#!/usr/bin/env bash
echo "\$*" >>"$T/gh.calls"
[ "\$GH_TOKEN" = sync-token ] && [ "\$4 \$5 \$6 \$7" = "--env mobile-release --repo owner/repo" ] || exit 1
[ ! -f "$T/gh.refuse.\$3" ] || exit 1
case "\$1 \$2" in
  "secret set") cat >"$T/secrets/\$3" ;;
  "secret delete") rm "$T/secrets/\$3" ;;
  *) exit 1 ;;
esac
STUB
chmod +x "$T/bin/"*
KEY_P8=$(printf -- '-----BEGIN PRIVATE KEY-----\nMC4CAQAwBQYDK2VwBCIEIA==\n-----END PRIVATE KEY-----\n' | base64 -w0)

# run <mode>: ios-cert.sh with a clean slate of calls; output in $T/out, exit code in $rc.
run() {
  rm -rf "$T/secrets" "$T/asc.calls" "$T/gh.calls" "$T/output" "$T/summary"; mkdir -p "$T/secrets"
  env -i PATH="$T/bin:/usr/bin:/bin" HOME="$T" TMPDIR="$T/tmp" GITHUB_ACTIONS=true GITHUB_OUTPUT="$T/output" GITHUB_STEP_SUMMARY="$T/summary" \
    GITHUB_REPOSITORY=owner/repo GH_TOKEN=sync-token DOZO_IOS_CERT_ASC="$T/bin/asc" DOZO_IOS_CERT_CA_DIR="$CA" \
    DOZO_ASC_KEY_ID=ABCDEFGHIJ DOZO_ASC_ISSUER_ID=00000000-0000-0000-0000-000000000000 DOZO_ASC_KEY_P8="$KEY_P8" \
    DOZO_IOS_DIST_CERT_P12="$DOZO_IOS_DIST_CERT_P12" DOZO_IOS_DIST_CERT_PASSWORD="$PASSWORD" \
    bash "$HERE/ios-cert.sh" "$@" >"$T/out" 2>&1
  rc=$?
  [ -z "$(ls -A "$T/tmp")" ] || { bad "$*: the scratch directory was left behind"; rm -rf "${T:?}/tmp/"*; }
}
last() { tail -n 1 "$T/out"; }
expect() { # expect <case> <rc> <pattern of the last line>
  [ "$rc" = "$2" ] && last | grep -qE "$3" || { bad "$1: exit $rc, last line: $(last)"; sed 's/^/    /' "$T/out"; }
}
created() { grep -q '^certificate ' "$T/asc.calls" 2>/dev/null; }

PASSWORD=old-password-1
current 200 "$PASSWORD"
run check
expect "200 days left" 0 '^IOS-CERT: NOTHING TO DO \(the distribution certificate lasts until 20[0-9-]+; it is renewed in its last 75 days\)$'
[ ! -e "$T/gh.calls" ] && [ ! -e "$T/asc.calls" ] || bad "200 days left: something was asked"

# 60 days: inside the window, so it renews.
current 60 "$PASSWORD"
run dry-run
expect "dry run" 0 '^IOS-CERT: PASS \(dry run: .*renews now; the token wrote and removed a probe secret in mobile-release; App Store Connect lists 2 distribution certificates, the current one among them: yes; .*stopped before creating a certificate\)$'
! created && [ -z "$(ls -A "$T/secrets")" ] && grep -q 'secret delete DOZO_IOS_CERT_PROBE' "$T/gh.calls" || bad "dry run: it created or stored something, or left the probe"

run check
expect "20 days left" 0 '^IOS-CERT: PASS \(renewed: a new distribution certificate, valid until 20[0-9-]+, is in DOZO_IOS_DIST_CERT_P12 with a new password; the current certificate \(until 20[0-9-]+\) is left to expire, not revoked; '
grep -qx 'certificate 0AAA .*' "$T/asc.calls" || bad "renewal: not asked with the current serial: $(cat "$T/asc.calls")"
! grep -q '^revoke' "$T/asc.calls" || bad "renewal: something was revoked"
NEWPASS=$(cat "$T/secrets/DOZO_IOS_DIST_CERT_PASSWORD" 2>/dev/null)
[[ $NEWPASS =~ ^[0-9a-f]{48}$ ]] || bad "renewal: the new password is not 24 random bytes"
base64 -d "$T/secrets/DOZO_IOS_DIST_CERT_P12" >"$T/new.p12" 2>/dev/null
P=$NEWPASS ssl pkcs12 -in "$T/new.p12" -passin env:P -nodes -out "$T/new.pem" || bad "renewal: the stored .p12 does not open with the stored password"
[ "$(ssl x509 -in "$T/new.pem" -noout -serial)" = serial=5EED ] || bad "renewal: the stored .p12 holds another certificate"
[ "$(ssl x509 -in "$T/new.pem" -noout -pubkey)" = "$(ssl pkey -in "$T/new.pem" -pubout)" ] || bad "renewal: the stored key is not the certificate's"
P=$NEWPASS openssl pkcs12 -in "$T/new.p12" -passin env:P -info -noout 2>&1 | grep -q 'MAC: sha1' || bad "renewal: the .p12's MAC is not SHA-1"
[ "$(P=$NEWPASS openssl pkcs12 -in "$T/new.p12" -passin env:P -info -noout 2>&1 | grep -c 'pbeWithSHA1And3-KeyTripleDES-CBC')" = 2 ] || bad "renewal: the .p12 is not 3DES throughout"
grep -qx renewed=true "$T/output" && grep -qx "sha1=$(ssl x509 -in "$T/new.pem" -noout -fingerprint -sha1 | cut -d= -f2 | tr -d :)" "$T/output" || bad "renewal: outputs: $(cat "$T/output")"
grep -q 'secret set DOZO_IOS_CERT_PROBE' "$T/gh.calls" && [ "$(sed -n 's/^secret set \([A-Z0-9_]*\).*/\1/p' "$T/gh.calls" | tail -n 2 | tr '\n' ' ')" = "DOZO_IOS_DIST_CERT_P12 DOZO_IOS_DIST_CERT_PASSWORD " ] ||
  bad "renewal: the token was not tried before, or the secrets were written in another order: $(cat "$T/gh.calls")"
grep -qF "::add-mask::$NEWPASS" "$T/out" || bad "renewal: the new password is not masked"
! grep -v '^::add-mask::' "$T/out" | grep -qF -e "$NEWPASS" -e "$(grep -A1 "BEGIN PRIVATE KEY" "$T/new.pem" | tail -n 1)" -e "$(head -c 40 "$T/secrets/DOZO_IOS_DIST_CERT_P12")" ||
  bad "renewal: key material in the output"
grep -qxF "$(last)" "$T/summary" || bad "renewal: the verdict is not in the summary"

# Each failure before the secrets are stored: no secret written, and a certificate made here revoked.
touch "$T/gh.refuse.DOZO_IOS_CERT_PROBE"
run check
expect "token cannot write" 2 '^IOS-CERT: FAIL \(the token cannot write the secrets of the environment mobile-release: DOZO_SYNC_TOKEN must be a classic token with the repo scope'
! created || bad "token cannot write: a certificate was made"
rm "$T/gh.refuse.DOZO_IOS_CERT_PROBE"
touch "$T/asc.refuse"
run check
expect "Apple refuses" 2 '^IOS-CERT: FAIL \(App Store Connect made no certificate .*409.*no secret was replaced\)$'
grep -q 'failed with 409' "$T/out" || bad "Apple refuses: Apple's reason is not shown"
rm "$T/asc.refuse"
touch "$T/asc.rogue"
run check
expect "not Apple's" 2 "^IOS-CERT: FAIL \(the new certificate does not chain to Apple's root through its WWDR intermediate; the certificate this run made was revoked again\)$"
grep -qx 'revoke C-new' "$T/asc.calls" && [ -z "$(ls -A "$T/secrets")" ] || bad "not Apple's: not revoked, or stored"
rm "$T/asc.rogue"
touch "$T/gh.refuse.DOZO_IOS_DIST_CERT_P12"
run check
expect "first write refused" 2 'could not be written .*; the certificate this run made was revoked again\)$'
rm "$T/gh.refuse.DOZO_IOS_DIST_CERT_P12"
touch "$T/gh.refuse.DOZO_IOS_DIST_CERT_PASSWORD"
run check
expect "second write refused" 2 '^IOS-CERT: FAIL \(DOZO_IOS_DIST_CERT_P12 holds the new certificate, but DOZO_IOS_DIST_CERT_PASSWORD could not be written, .*mode renew\)$'
[ "$(grep -c 'secret set DOZO_IOS_DIST_CERT_PASSWORD' "$T/gh.calls")" = 3 ] && ! grep -q '^revoke' "$T/asc.calls" || bad "second write refused: not tried three times, or the stored certificate was revoked"
rm "$T/gh.refuse.DOZO_IOS_DIST_CERT_PASSWORD"

# A .p12 that does not open: a failure for check, a renewal for renew; an empty secret: a failure.
PASSWORD=wrong
run check
expect "wrong password" 2 '^IOS-CERT: FAIL \(DOZO_IOS_DIST_CERT_PASSWORD does not open DOZO_IOS_DIST_CERT_P12, .*mode renew\)$'
run renew
expect "renew a .p12 that does not open" 0 '^IOS-CERT: PASS \(renewed: .*the .p12 that did not open is left to expire'
grep -qx 'certificate - .*' "$T/asc.calls" || bad "renew a .p12 that does not open: $(cat "$T/asc.calls")"
PASSWORD=old-password-1
current 200 "$PASSWORD"
run renew
expect "renew before the window" 0 '^IOS-CERT: PASS \(renewed: '
DOZO_IOS_DIST_CERT_P12=""
run check
expect "empty secret" 2 'is empty: the job must name the environment mobile-release'
run
[ "$rc" = 64 ] || bad "no mode: exit $rc"
run confirm abc
[ "$rc" = 64 ] || bad "confirm with no SHA-1: exit $rc"

# confirm: the release's setup step (a stub) and the keychain's certificate (security, a stub).
mkdir -p "$T/confirm"
cp "$HERE/ios-cert.sh" "$T/confirm/"
cat >"$T/confirm/release-ci.sh" <<STUB
#!/usr/bin/env bash
echo "\$1 \$DOZO_CI_DIR" >>"$T/release.calls"
mkdir -p "\$DOZO_CI_DIR"
[ "\$1" != setup ] || [ ! -f "$T/setup.refuse" ] || { echo "[ios-release] FAIL: no valid distribution identity" >&2; exit 2; }
STUB
printf '#!/usr/bin/env bash\necho "SHA-1 hash: %s"\n' "$(printf 'AB%.0s' {1..20})" >"$T/bin/security"
chmod +x "$T/confirm/release-ci.sh" "$T/bin/security"
SHA_OK=$(printf 'AB%.0s' {1..20})
confirm() {
  rm -f "$T/release.calls"
  env -i PATH="$T/bin:/usr/bin:/bin" TMPDIR="$T/tmp" bash "$T/confirm/ios-cert.sh" confirm "$1" >"$T/out" 2>&1; rc=$?
  [ "$(cut -d' ' -f1 "$T/release.calls" | tr '\n' ' ')" = "setup cleanup " ] || bad "confirm: setup then cleanup expected: $(cat "$T/release.calls")"
}
confirm "$SHA_OK"
expect "confirm" 0 "^IOS-CERT: PASS \(the release's setup step imported the stored secrets"
confirm "$(printf 'CD%.0s' {1..20})"
expect "confirm another certificate" 2 '^IOS-CERT: FAIL \(the stored .p12 does not hold the certificate this run made\)$'
touch "$T/setup.refuse"
confirm "$SHA_OK"
expect "confirm refused" 2 "^IOS-CERT: FAIL \(the release's setup step refuses the stored secrets"

# The workflow: main only, the token named once, actions pinned, the confirm job after a renewal only.
grep -qx "    if: github.ref == 'refs/heads/main'" "$WORKFLOW" || bad "workflow: the renew job is not limited to main"
[ "$(grep -c 'secrets.DOZO_SYNC_TOKEN' "$WORKFLOW")" = 1 ] || bad "workflow: DOZO_SYNC_TOKEN is named more than once"
! grep -E '^\s*-? *uses:' "$WORKFLOW" | grep -vqE '@[0-9a-f]{40} # v' || bad "workflow: an action is not pinned to a commit"
grep -qx "    if: needs.renew.outputs.renewed == 'true'" "$WORKFLOW" || bad "workflow: confirm does not wait for a renewal"
! grep -qE 'pull_request|workflow_run' "$WORKFLOW" || bad "workflow: a trigger a pull request can reach"

[ "$FAILED" = 0 ] && echo "[ios-cert.test] all cases pass"
exit "$FAILED"

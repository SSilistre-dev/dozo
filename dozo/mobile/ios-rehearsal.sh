#!/usr/bin/env bash
# On a macOS runner with the branded tree in .build/stage: the release's own steps with a made-up team, a made-up
# App Store Connect key and a self-signed certificate named like a distribution one, as far as they
# go before only a real Apple account can answer. It proves what no offline test can: the run's own
# keychain is on the search list xcodebuild reads, the certificate's serial is read, the
# generated project's targets are found and take manual signing, the archive builds on what
# prepare left before any key was there, and the first question to Apple is asked (and refused:
# the key is nobody's). Nothing is signed, uploaded or submitted.
# Only for the dozo-mobile-ios-sim workflow's throwaway runner: it trusts the made-up certificate
# for the whole machine (sudo) and leaves that trust behind, since taking it back waits for a person.
# Usage: ios-rehearsal.sh. Exit 0, 2 when a step did not go as far as it should.
set -euo pipefail
[ "${GITHUB_ACTIONS:-}" = true ] || { echo "[rehearsal] FAILED: this is for a throwaway CI runner, not a person's Mac" >&2; exit 2; }
here=$(cd "$(dirname "$0")" && pwd)
work=$(mktemp -d "${RUNNER_TEMP:-/tmp}/dozo-ios-rehearsal.XXXXXX")
export DOZO_CI_DIR="$work/ci"
project="$here/.build/stage/src/apps/mobile/ios/Dozo.xcodeproj"
say() { echo "[rehearsal] $*"; }
die() { echo "[rehearsal] FAILED: $*" >&2; exit 2; }
trap '"$here/release-ci.sh" cleanup || true; rm -rf "$work"' EXIT

# macOS's own openssl: `security import` reads the .p12 it writes.
cat >"$work/req.cnf" <<'CNF'
[req]
distinguished_name = dn
x509_extensions = ext
prompt = no
[dn]
CN = Apple Distribution: Rehearsal Holder (ABCDE12345)
[ext]
basicConstraints = critical, CA:false
keyUsage = critical, digitalSignature
extendedKeyUsage = critical, codeSigning
CNF
/usr/bin/openssl req -x509 -newkey rsa:2048 -nodes -days 2 -config "$work/req.cnf" \
  -keyout "$work/key.pem" -out "$work/cert.pem"
/usr/bin/openssl pkcs12 -export -inkey "$work/key.pem" -in "$work/cert.pem" -out "$work/id.p12" -passout pass:rehearsal
/usr/bin/openssl ecparam -name prime256v1 -genkey -noout | /usr/bin/openssl pkcs8 -topk8 -nocrypt -out "$work/key.p8"
sudo security add-trusted-cert -d -r trustRoot -p codeSign -k /Library/Keychains/System.keychain "$work/cert.pem"

export DOZO_ASC_KEY_ID=REHEARSAL0 DOZO_ASC_ISSUER_ID=00000000-0000-0000-0000-000000000000 DOZO_APPLE_TEAM_ID=ABCDE12345
before=$(security list-keychains -d user)
head=$(git -C "$here" rev-parse --short=12 HEAD)

# The plan is the first thing a release asks Apple: this key is refused, the run says so, and the
# key is not a file any more when the step has ended.
out=$(DOZO_ASC_KEY_P8=$(base64 -i "$work/key.p8") "$here/release-ci.sh" plan 2>&1) && die "release-ci.sh plan passed with a key Apple has never seen"
echo "$out"
grep -q 'failed with 401' <<<"$out" || die "the plan did not reach App Store Connect"
[ "$(tail -n 1 <<<"$out")" = "IOS-RELEASE: FAIL ($head: App Store Connect did not say what is live; nothing was built)" ] ||
  die "release-ci.sh plan did not end with its verdict"
[ ! -e "$DOZO_CI_DIR/AuthKey.p8" ] || die "plan left the key file behind"

# The plan Apple would not give, by hand. Then the steps in the release's order: prepare with no
# key and no keychain on the machine, setup, run.
number=$(date -u +%y%m%d%H%M)
printf 'VERSION=9.8.7\nNUMBER=%s\n' "$number" >"$DOZO_CI_DIR/plan.conf"
out=$("$here/release-ci.sh" prepare 2>&1) || { echo "$out"; die "release-ci.sh prepare failed"; }
echo "$out"
grep -qx '\[mobile\] version: 9.8.7 (DOZO_IOS_VERSION)' <<<"$out" || die "the version was not taken"
grep -qx '\[mobile\] prepare PASS' <<<"$out" || die "build.sh prepare did not pass"

DOZO_ASC_KEY_P8=$(base64 -i "$work/key.p8") DOZO_IOS_DIST_CERT_P12=$(base64 -i "$work/id.p12") \
  DOZO_IOS_DIST_CERT_PASSWORD=rehearsal "$here/release-ci.sh" setup
out=$("$here/release-ci.sh" prepare 2>&1) && die "release-ci.sh prepare ran with the key and the keychain on the machine"
grep -q 'prepare runs before setup' <<<"$out" || die "prepare did not say why it refused: $out"

# codesign signs with the run's keychain and waits for nobody: a key the keychain does not hand
# to codesign would open a dialog here and the job would stand still.
sha1=$(/usr/bin/openssl x509 -noout -fingerprint -sha1 -in "$work/cert.pem" | cut -d= -f2 | tr -d :)
cp /usr/bin/true "$work/signed"
codesign --force --sign "$sha1" --keychain "$DOZO_CI_DIR/signing.keychain-db" "$work/signed"
codesign --display --verbose=2 "$work/signed" 2>&1 | grep -q '^Authority=Apple Distribution: Rehearsal Holder' ||
  die "codesign did not sign with the certificate in the run's keychain"

# run: the archive takes what prepare left (no second install, no second prebuild) and stops where
# it asks Apple for the profiles.
out=$("$here/release-ci.sh" run 2>&1) && die "release-ci.sh run passed without a profile"
echo "$out"
! grep -qE '^\[mobile\] (deps|prepare|stage): [0-9]+s$' <<<"$out" || die "the archive did the prepared work again"
# The identity is valid on the search list xcodebuild reads (the user's own, not the build's HOME).
grep -qE "^\[mobile\] signing identity $sha1: valid on the keychain search list \([0-9]+ valid identities\)$" <<<"$out" ||
  die "the run's identity is not valid on the keychain search list xcodebuild reads"
grep -q '^\[mobile\] signing by hand: [0-9]* targets (dev\.ssilistre\.dozo ' <<<"$out" ||
  die "the keychain's certificate or the project's targets were not read"
grep -q 'GET /v1/certificates.* failed with 401' <<<"$out" || die "the profiles step did not reach App Store Connect"
[ "$(tail -n 1 <<<"$out")" = "IOS-RELEASE: FAIL ($head as 9.8.7 ($number): build.sh archive failed; nothing was uploaded)" ] ||
  die "release-ci.sh run did not end with its verdict"
[ "$(security list-keychains -d user)" = "$before" ] || die "the build changed the user's own keychain list"
[ -z "$(find "$HOME/Library/MobileDevice" "$HOME/Library/Developer/Xcode/UserData/Provisioning Profiles" -name '*.mobileprovision' 2>/dev/null)" ] ||
  die "a profile was left in the home directory"

# Manual signing on the project that prepare generated, read back through Xcode.
tc="$here/.toolchain"
awk -F '\t' '{ print $2 "\tDozo release " $2 }' <(GEM_HOME="$tc/gems" GEM_PATH="$tc/gems" "$tc/ruby/bin/ruby" "$here/ios-signing.rb" "$project" list) >"$work/names"
GEM_HOME="$tc/gems" GEM_PATH="$tc/gems" "$tc/ruby/bin/ruby" "$here/ios-signing.rb" "$project" set ABCDE12345 "$sha1" "$work/names"
settings=$(xcodebuild -project "$project" -alltargets -configuration Release -showBuildSettings 2>/dev/null)
while IFS=$'\t' read -r id name; do
  grep -qx "    PROVISIONING_PROFILE_SPECIFIER = $name" <<<"$settings" || die "Xcode does not read the profile of $id from the project"
done <"$work/names"
[ "$(grep -c '^    CODE_SIGN_STYLE = Manual$' <<<"$settings")" -ge "$(wc -l <"$work/names")" ] || die "a target is not signed by hand"
[ "$(grep -c "^    CODE_SIGN_IDENTITY = $sha1\$" <<<"$settings")" -ge "$(wc -l <"$work/names")" ] || die "a target is not signed with the keychain's certificate"
"$here/release-ci.sh" cleanup
[ ! -e "$DOZO_CI_DIR" ] || die "cleanup left files of the run: $(ls -A "$DOZO_CI_DIR" | tr '\n' ' ')"
say "PASS: $(wc -l <"$work/names" | tr -d ' ') targets ($(cut -f1 "$work/names" | tr '\n' ' '))"

#!/usr/bin/env bash
# TEMPORARY diagnostic (removed before merge): on a throwaway macOS runner, with a made-up
# certificate, which keychain search list xcodebuild reads when HOME is not the user's home.
set -uo pipefail
[ "${GITHUB_ACTIONS:-}" = true ] || exit 2
here=$(cd "$(dirname "$0")" && pwd)
work=$(mktemp -d "${RUNNER_TEMP:-/tmp}/probe.XXXXXX")
export DOZO_CI_DIR="$work/ci"
cat >"$work/req.cnf" <<'CNF'
[req]
distinguished_name = dn
x509_extensions = ext
prompt = no
[dn]
CN = Apple Distribution: Probe Holder (ABCDE12345)
OU = ABCDE12345
O = Probe Holder
C = US
[ext]
basicConstraints = critical, CA:false
keyUsage = critical, digitalSignature
extendedKeyUsage = critical, codeSigning
CNF
/usr/bin/openssl req -x509 -newkey rsa:2048 -nodes -days 2 -config "$work/req.cnf" -keyout "$work/key.pem" -out "$work/cert.pem" 2>/dev/null
/usr/bin/openssl pkcs12 -export -inkey "$work/key.pem" -in "$work/cert.pem" -out "$work/id.p12" -passout pass:probe
/usr/bin/openssl ecparam -name prime256v1 -genkey -noout | /usr/bin/openssl pkcs8 -topk8 -nocrypt -out "$work/key.p8"
sudo security add-trusted-cert -d -r trustRoot -p codeSign -k /Library/Keychains/System.keychain "$work/cert.pem"
sha1=$(/usr/bin/openssl x509 -noout -fingerprint -sha1 -in "$work/cert.pem" | cut -d= -f2 | tr -d :)
DOZO_ASC_KEY_ID=PROBE00000 DOZO_ASC_ISSUER_ID=00000000-0000-0000-0000-000000000000 DOZO_APPLE_TEAM_ID=ABCDE12345 \
  DOZO_ASC_KEY_P8=$(base64 -i "$work/key.p8") DOZO_IOS_DIST_CERT_P12=$(base64 -i "$work/id.p12") \
  DOZO_IOS_DIST_CERT_PASSWORD=probe "$here/release-ci.sh" setup
kc=$DOZO_CI_DIR/signing.keychain-db

gem install --user-install --no-document xcodeproj >/dev/null 2>&1 || gem install --user-install --no-document xcodeproj
mkdir -p "$work/p"; echo 'int main(void){return 0;}' >"$work/p/main.c"
ruby -e 'require "xcodeproj"; p = Xcodeproj::Project.new(ARGV[0]); t = p.new_target(:command_line_tool, "probe", :osx, "14.0")
  t.add_file_references([p.main_group.new_file(ARGV[1])]); p.save' "$work/p/probe.xcodeproj" "$work/p/main.c" || { echo "no project"; exit 2; }
probe() { # probe <label> <home>
  local log="$work/$1.log"
  echo "== $1: HOME=$2"
  echo "   search list: $(HOME=$2 security list-keychains -d user | tr -d ' "' | tr '\n' ' ')"
  echo "   find-identity -v on the search list: $(HOME=$2 security find-identity -v -p codesigning | grep -c "$sha1") of the run's SHA-1"
  HOME=$2 xcodebuild build -project "$work/p/probe.xcodeproj" -target probe -configuration Release SYMROOT="$work/p/build-$1" \
    CODE_SIGN_STYLE=Manual CODE_SIGN_IDENTITY="$sha1" DEVELOPMENT_TEAM=ABCDE12345 >"$log" 2>&1
  echo "   xcodebuild: exit $?; $(grep -m1 -E 'error:|BUILD SUCCEEDED' "$log" | cut -c1-200)"
  grep -q 'BUILD SUCCEEDED' "$log" && codesign -dvv "$work/p/build-$1/Release/probe" 2>&1 | grep -m1 '^Authority=' | sed 's/^/   /'
}
real=$HOME fake="$work/home"; mkdir -p "$fake"
before=$(security list-keychains -d user)
# A: as build.sh does now: the list set under a HOME of the build's own.
HOME=$fake security list-keychains -d user -s "$kc"; HOME=$fake security default-keychain -d user -s "$kc"
echo "   real list after A's change: $(security list-keychains -d user | tr -d ' "' | tr '\n' ' ')"
probe A-build-home "$fake"
probe A-real-home "$real"
# B: the run's keychain first on the real user's list.
# shellcheck disable=SC2046
security list-keychains -d user -s "$kc" $(security list-keychains -d user | tr -d '"')
probe B-real-home "$real"
probe B-build-home "$fake"
security list-keychains -d user -s $(tr -d '"' <<<"$before")
"$here/release-ci.sh" cleanup

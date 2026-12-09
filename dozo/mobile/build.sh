#!/usr/bin/env bash
# Builds the Dozo iOS app for the simulator. It runs on the host: Docker cannot build an iOS app.
# The app is upstream's Expo app (apps/mobile), built from the branded staged tree, never from the
# source tree. No Apple account, signing, device or cloud build is involved (README.md).
# Usage: dozo/mobile/build.sh check|sim|prepare|archive|upload|clean
#   check   stage and brand, install the JavaScript dependencies, resolve the Expo config and fail
#           unless it carries the Dozo values and nothing of upstream's accounts
#   sim     check, then prebuild, pod install, a Release build for the simulator, and install and
#           launch it on a simulator this script creates ("Dozo build")
#   prepare Mac only: check, then everything of archive that needs no secret (CocoaPods, the
#           native project, the build number). archive does this itself; it is a step of its own
#           so that a machine can run other people's install scripts before any key is on it
#   archive Mac only: check, then a signed Release archive and an .ipa for the App Store
#           (.build/ipa), signed through an App Store Connect API key (below)
#   upload  Mac only: upload that .ipa to TestFlight with the same key
#   clean   delete that simulator and the build output (.build); the toolchain stays
# Node, pnpm, CocoaPods and every cache go into dozo/mobile/.toolchain (git-ignored), the staged
# tree, node_modules, the Xcode project and DerivedData into dozo/mobile/.build. HOME points into
# the toolchain while they run, so nothing is written to ~/.npm, ~/.cache, ~/.cocoapods, ~/.expo,
# ~/Library/Developer/Xcode/DerivedData, a shell profile, Homebrew or a global npm or gem directory.
# Needs Xcode with an iOS simulator runtime, Docker (to stage and brand) and network access.
# DOZO_MOBILE_API_URL: the server the app opens with (default https://app.dozo.bot).
# DOZO_MOBILE_RELAY_URL: the relay the app pairs through without naming it (default https://relay.dozo.bot).
# DOZO_MOBILE_DEVICE: the simulator device type (default "iPhone 17").
# DOZO_MOBILE_STORE_BUILD=1: the App Store build, which sells nothing (no plan, price or payment
# page; apps/mobile/lib/dozo-store-build.ts). archive always makes it; set it for sim to see it.
# archive and upload need an App Store Connect API key and the Apple team; with any of these unset
# they print "skipped" and exit 0 without building anything:
# DOZO_ASC_KEY_ID: the key's id (10 characters). DOZO_ASC_ISSUER_ID: the issuer id (a UUID).
# DOZO_ASC_KEY_P8: the .p8 file, as a path or as its base64 text. DOZO_APPLE_TEAM_ID: the team id.
# DOZO_IOS_BUILD_NUMBER: the build number a TestFlight upload must raise (default: the UTC time as
# yymmddHHMM). The key is copied for the length of the run into a private directory under .build and
# removed on exit; it is never printed or kept in the repository.
# For a machine that is not the owner's Mac (the dozo-mobile-ios workflow; README, Release):
# DOZO_MOBILE_STAGE_READY=1: the branded tree is already in .build/stage; Docker is not needed.
# DOZO_IOS_VERSION: the version the app ships as, instead of the staged app.json's.
# DOZO_IOS_PREPARED=1: `prepare` already ran with the same DOZO_IOS_VERSION and
# DOZO_IOS_BUILD_NUMBER; archive only signs, archives and exports what it left.
# DOZO_IOS_KEYCHAIN: a keychain file holding the team's distribution identity. archive then signs
# by hand with it and with App Store profiles it takes from App Store Connect, and Xcode is not
# allowed to create a certificate or a profile. For the build the keychain goes first on the
# user's keychain search list, which is put back when it ends.
# Exit 0 ok, 2 failed, 64 usage.
set -euo pipefail
KEYDIR=""
PROFILES=""
SIGN_SHA1=""
# The user's keychain search list before manual signing put the run's keychain first ("" = untouched).
SEARCH_BEFORE=""
# The HOME xcodebuild archives and exports with: manual signing needs the user's own (below).
XCODE_HOME=""
on_exit() {
  local rc=$? f
  [ -z "$KEYDIR" ] || rm -rf "$KEYDIR"
  if [ -n "$SEARCH_BEFORE" ]; then
    # shellcheck disable=SC2086 # one argument per keychain; their paths have no spaces
    HOME="$HOST_HOME" security list-keychains -d user -s $SEARCH_BEFORE >/dev/null 2>&1 || true
  fi
  # The profiles manual signing installed for Xcode, by name: the folders may hold a person's own.
  if [ -n "$PROFILES" ] && [ -f "$PROFILES/installed" ]; then
    while IFS= read -r f; do rm -f "$f"; done <"$PROFILES/installed"
    rm -rf "$PROFILES"
  fi
  [ "$rc" -eq 0 ] || [ "$rc" -eq 64 ] || exit 2
}
trap on_exit EXIT

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ROOT="$(cd "$HERE/../.." && pwd)"
TC="$HERE/.toolchain"
OUT="$HERE/.build"
# The versions upstream builds with (apps/mobile/eas.json, the root packageManager field).
NODE_VERSION=24.22.2
NODE_SHA256_arm64=1f5ac075be50bed4780ea3be19a007fda95ea4d527d28d76d0b91de47d915115
NODE_SHA256_x64=6965578fd823e72c1b5387f5ab84cb25368f886e02eb8779e6f0fce6b91c27b7
PNPM_VERSION=12.18.0
COCOAPODS_VERSION=1.16.2
API_URL="${DOZO_MOBILE_API_URL:-https://app.dozo.bot}"
RELAY_URL="${DOZO_MOBILE_RELAY_URL:-https://relay.dozo.bot}"
DEVICE_TYPE="${DOZO_MOBILE_DEVICE:-iPhone 17}"
DEVICE_NAME="Dozo build"
MIN_FREE_GB=15
NUMBER="${DOZO_IOS_BUILD_NUMBER:-$(date -u +%y%m%d%H%M)}"
# A stage of this build's own: the shared dozo/.stage belongs to the Docker stack.
export DOZO_STAGE_DIR="$OUT/stage"
# Like `make`: the stage is HEAD plus the uncommitted and untracked working tree (DOZO_STAGE_WORKTREE= for HEAD only).
export DOZO_STAGE_WORKTREE="${DOZO_STAGE_WORKTREE-1}"
SRC="$DOZO_STAGE_DIR/src"
APP="$SRC/apps/mobile"
HOST_RUBY="$(command -v ruby || true)"
HOST_HOME="${HOME:-}"

say() { echo "[mobile] $*"; }
die() { echo "[mobile] FAILED: $1" >&2; exit "${2:-2}"; }
timed() { local t=$SECONDS; "$@"; say "$1: $((SECONDS - t))s"; }

preflight() {
  [ "$(uname -s)" = Darwin ] || die "this builds an iOS app: run it on a Mac"
  local free; free=$(df -g "$HERE" | awk 'NR == 2 { print $4 }')
  [ "$free" -ge "$MIN_FREE_GB" ] || die "only ${free} GB free: the build needs $MIN_FREE_GB GB"
  say "free disk: ${free} GB"
}

# Docker's context and credentials live in the real home: stage and brand before HOME moves.
# DOZO_MOBILE_STAGE_READY=1: the branded tree is already in .build/stage, made where Docker runs
# (a hosted macOS runner has none). The config check and the generated project's check still run.
stage() {
  if [ "${DOZO_MOBILE_STAGE_READY:-}" = 1 ]; then
    [ -f "$DOZO_STAGE_DIR/stage.complete" ] || die "DOZO_MOBILE_STAGE_READY=1, but $DOZO_STAGE_DIR holds no complete stage"
    need_stage
    say "stage: the branded tree given in $DOZO_STAGE_DIR"
    return 0
  fi
  "$ROOT/dozo/docker/build.sh" stage
  "$ROOT/dozo/docker/build.sh" brand
}

# From here on every tool sees the toolchain as its home and only the toolchain and the system on
# PATH, so a cache it keeps "under ~" lands in .toolchain and no host node, pod or gem is picked up.
seal() {
  mkdir -p "$TC/home" "$TC/cache"
  export HOME="$TC/home"
  export PATH="$TC/node/bin:$TC/pnpm/bin:$TC/gems/bin:$TC/ruby/bin:/usr/bin:/bin:/usr/sbin:/sbin"
  export npm_config_cache="$TC/cache/npm"
  export npm_config_update_notifier=false COREPACK_HOME="$TC/cache/corepack"
  export XDG_CACHE_HOME="$TC/cache/xdg" XDG_DATA_HOME="$TC/home/.local/share"
  export XDG_STATE_HOME="$TC/home/.local/state" XDG_CONFIG_HOME="$TC/home/.config"
  export GEM_HOME="$TC/gems" GEM_PATH="$TC/gems" GEM_SPEC_CACHE="$TC/cache/gem-specs"
  export CP_HOME_DIR="$TC/cache/cocoapods" CP_CACHE_DIR="$TC/cache/cocoapods-downloads"
  # LC_ALL too: it wins over LANG, and CocoaPods stops in a caller's LC_ALL=C.
  export COCOAPODS_DISABLE_STATS=1 LANG=en_US.UTF-8 LC_ALL=en_US.UTF-8
  # No telemetry, no Expo account, no upload to a crash-report account.
  export EXPO_NO_TELEMETRY=1 EXPO_OFFLINE=1 DO_NOT_TRACK=1 CI=1 SENTRY_DISABLE_AUTO_UPLOAD=true
  unset EXPO_TOKEN EAS_BUILD_PROFILE SENTRY_AUTH_TOKEN SENTRY_ORG SENTRY_PROJECT SENTRY_URL \
    GOOGLE_SERVICES_JSON RAKAZO_PASSKEY_DEVELOPER_MODE
  export EXPO_PUBLIC_API_URL="$API_URL" EXPO_PUBLIC_DOZO_RELAY_URL="$RELAY_URL"
  export EXPO_PUBLIC_DOZO_STORE_BUILD="${DOZO_MOBILE_STORE_BUILD:-0}"
}

toolchain() {
  local arch sum tar
  if [ "$("$TC/node/bin/node" --version 2>/dev/null)" != "v$NODE_VERSION" ]; then
    case "$(uname -m)" in
      arm64) arch=arm64; sum=$NODE_SHA256_arm64 ;;
      x86_64) arch=x64; sum=$NODE_SHA256_x64 ;;
      *) die "no Node build for $(uname -m)" ;;
    esac
    say "installing Node $NODE_VERSION into .toolchain"
    tar="$TC/cache/node.tar.xz"
    curl --proto '=https' --tlsv1.2 -fsSL -o "$tar" \
      "https://nodejs.org/dist/v$NODE_VERSION/node-v$NODE_VERSION-darwin-$arch.tar.xz"
    echo "$sum  $tar" | shasum -a 256 -c - >/dev/null || die "the Node download does not match its checksum"
    rm -rf "$TC/node"; mkdir -p "$TC/node"
    tar -xJf "$tar" -C "$TC/node" --strip-components 1
    rm -f "$tar"
  fi
  if [ "$(pnpm --version 2>/dev/null)" != "$PNPM_VERSION" ]; then
    say "installing pnpm $PNPM_VERSION into .toolchain"
    npm install --global --prefix "$TC/pnpm" --no-fund --no-audit "pnpm@$PNPM_VERSION" >/dev/null
  fi
}

# CocoaPods is only needed for a build. Its gems need Ruby 3.3 or newer and macOS ships 2.6, so a
# Ruby already on the host is used, read-only: DOZO_MOBILE_RUBY, the one on PATH, or the one
# Homebrew carries for itself. The gems go into the toolchain; no Ruby is installed.
find_ruby() {
  local r
  for r in "${DOZO_MOBILE_RUBY:-}" "$HOST_RUBY" /opt/homebrew/Library/Homebrew/vendor/portable-ruby/current/bin/ruby \
    /usr/local/Homebrew/Library/Homebrew/vendor/portable-ruby/current/bin/ruby; do
    [ -x "$r" ] && "$r" -e 'exit(RUBY_VERSION.split(".").map(&:to_i).first(2).<=>([3, 3]) >= 0 ? 0 : 1)' 2>/dev/null \
      && { echo "$r"; return 0; }
  done
  return 1
}

cocoapods() {
  local ruby
  ruby=$(find_ruby) || die "CocoaPods needs Ruby 3.3 or newer and none was found: set DOZO_MOBILE_RUBY to one"
  # Only ruby and gem are linked in: the directory they come from (a Homebrew bin, say) may hold a
  # host node or pod, and it never joins PATH.
  mkdir -p "$TC/ruby/bin"
  ln -sf "$ruby" "$TC/ruby/bin/ruby"; ln -sf "$(dirname "$ruby")/gem" "$TC/ruby/bin/gem"
  [ "$(command -v pod || true)" != "" ] && [ "$(command -v pod)" != "$GEM_HOME/bin/pod" ] && die "a pod outside the toolchain is on PATH"
  [ "$(pod --version 2>/dev/null)" = "$COCOAPODS_VERSION" ] && return 0
  say "installing CocoaPods $COCOAPODS_VERSION into .toolchain ($("$ruby" --version | cut -d' ' -f1,2), a few minutes, once)"
  rm -rf "$GEM_HOME"
  gem install cocoapods --version "$COCOAPODS_VERSION" --no-document --install-dir "$GEM_HOME" \
    --bindir "$GEM_HOME/bin" >"$TC/cache/gem-install.log" 2>&1 \
    || die "gem install cocoapods failed ($TC/cache/gem-install.log)"
}

deps() {
  need_stage
  ( cd "$SRC" && pnpm install --frozen-lockfile --store-dir "$TC/cache/pnpm-store" --filter "@rakazo/mobile..." ) >"$OUT/pnpm-install.log" 2>&1 \
    || die "pnpm install failed ($OUT/pnpm-install.log)"
}

need_stage() { [ -f "$APP/app.json" ] || die "no staged tree at $SRC"; }

# DOZO_IOS_VERSION goes into the staged app.json, which the config, the native project and the
# JavaScript bundle are all made from; the repository's files are not touched. The unattended
# release counts the version up from the one live on the App Store, so no commit has to pin it.
version() {
  [ -n "${DOZO_IOS_VERSION:-}" ] || return 0
  [[ "$DOZO_IOS_VERSION" =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]] || die "DOZO_IOS_VERSION is not a version like 1.2.3"
  need_stage
  node -e 'const fs = require("node:fs"); const [file, version] = process.argv.slice(1);
    const json = JSON.parse(fs.readFileSync(file, "utf8")); json.expo.version = version;
    fs.writeFileSync(file, JSON.stringify(json, null, 2) + "\n");' "$APP/app.json" "$DOZO_IOS_VERSION" \
    || die "cannot write the version into $APP/app.json"
  say "version: $DOZO_IOS_VERSION (DOZO_IOS_VERSION)"
}

# The resolved Expo config is what the native project is generated from: it must carry the Dozo
# values and nothing that ties the build to upstream's accounts. The old name may remain only in
# the identifiers the brand overlay keeps on purpose (dozo/brand/README.md, "Identifiers").
check_config() {
  ( cd "$APP" && pnpm exec expo config --type public --json ) >"$OUT/expo-config.json" 2>"$OUT/expo-config.log" \
    || die "expo config failed ($OUT/expo-config.log)"
  node "$HERE/check-config.mjs" "$OUT/expo-config.json" "$API_URL"
  [ -z "${DOZO_IOS_VERSION:-}" ] \
    || [ "$(node -p 'require(process.argv[1]).version' "$OUT/expo-config.json")" = "$DOZO_IOS_VERSION" ] \
    || die "the resolved Expo config does not carry the version $DOZO_IOS_VERSION"
}

# One simulator of this script's own, so nobody else's device is booted, changed or shut down.
device() {
  local udid
  udid=$(xcrun simctl list devices | sed -n "s/^ *$DEVICE_NAME (\([0-9A-F-]*\)).*/\1/p" | head -n 1)
  [ -n "$udid" ] || udid=$(xcrun simctl create "$DEVICE_NAME" "$DEVICE_TYPE") \
    || die "cannot create a \"$DEVICE_TYPE\" simulator (xcrun simctl list devicetypes)"
  echo "$udid"
}

# The generated Xcode project and Pods, from the staged tree.
native_project() {
  local foreign
  # The generated project is throwaway: prebuild always starts from nothing.
  ( cd "$APP" && pnpm exec expo prebuild --platform ios --clean --no-install ) >"$OUT/prebuild.log" 2>&1 \
    || die "expo prebuild failed ($OUT/prebuild.log)"
  # Xcode's script phases find node here, not through a version manager in a shell profile.
  echo "export NODE_BINARY=\"$TC/node/bin/node\"" >"$APP/ios/.xcode.env.local"
  ( cd "$APP/ios" && pod install ) >"$OUT/pod-install.log" 2>&1 || die "pod install failed ($OUT/pod-install.log)"
  # The generated project (Info.plist, entitlements, Expo.plist, the Xcode project), not only the
  # config it came from: nothing of upstream's accounts, ids or domain may have reached it.
  foreign=$(grep -rIlE 'com\.rakazo|07f7eb04|u\.expo\.dev|inbox-?zero|rakazo\.(com|ai|app)' "$APP/ios" --exclude-dir=Pods || true)
  [ -z "$foreign" ] || die "the generated iOS project names upstream's account, ids or domain: $foreign"
  store_review_fields
}

# What App Review reads from the generated app, not only from the config it came from: the status
# bar follows the app's theme, Face ID is explained in the app's words, and the privacy manifest
# names the required-reason APIs.
store_review_fields() {
  local plist="$APP/ios/Dozo/Info.plist" privacy="$APP/ios/Dozo/PrivacyInfo.xcprivacy"
  [ "$(/usr/libexec/PlistBuddy -c 'Print :UIViewControllerBasedStatusBarAppearance' "$plist" 2>/dev/null)" = false ] \
    || die "$plist: UIViewControllerBasedStatusBarAppearance is not false, so the status bar ignores the app's theme"
  case "$(/usr/libexec/PlistBuddy -c 'Print :NSFaceIDUsageDescription' "$plist" 2>/dev/null)" in
    "Dozo "*) ;;
    *) die "$plist: NSFaceIDUsageDescription is missing or not the app's own text, and app lock asks for Face ID" ;;
  esac
  [ -f "$privacy" ] || die "no $privacy"
  for reason in CA92.1 C617.1 35F9.1 E174.1; do
    grep -q "$reason" "$privacy" || die "$privacy does not declare the required-reason API reason $reason"
  done
}

build() {
  local udid app id
  xcrun --find xcodebuild >/dev/null 2>&1 || die "Xcode not found"
  cocoapods
  udid=$(device)
  native_project
  say "xcodebuild (Release, simulator): the log is $OUT/xcodebuild.log"
  xcodebuild -workspace "$APP/ios/Dozo.xcworkspace" -scheme Dozo -configuration Release \
    -sdk iphonesimulator -destination "id=$udid" -derivedDataPath "$OUT/derived" \
    -clonedSourcePackagesDirPath "$OUT/derived/SourcePackages" \
    CLANG_MODULE_CACHE_PATH="$OUT/derived/ModuleCache.noindex" COMPILER_INDEX_STORE_ENABLE=NO \
    build >"$OUT/xcodebuild.log" 2>&1 || die "xcodebuild failed ($OUT/xcodebuild.log)"
  app="$OUT/derived/Build/Products/Release-iphonesimulator/Dozo.app"
  [ -d "$app" ] || die "the build left no $app"
  id=$(/usr/libexec/PlistBuddy -c 'Print :CFBundleIdentifier' "$app/Info.plist")
  xcrun simctl bootstatus "$udid" -b >/dev/null
  xcrun simctl install "$udid" "$app"
  xcrun simctl launch "$udid" "$id" >/dev/null
  say "app: $app ($(du -sh "$app" | cut -f1)), bundle id $id"
  say "simulator: $udid (screenshot: xcrun simctl io $udid screenshot shot.png)"
}

# archive and upload sign and upload through an App Store Connect API key. Missing values are a
# skip, not a failure: a build without the owner's Apple account is the normal case. Values that
# are set but malformed are a failure. Only the names are ever printed, never a value.
asc_credentials() {
  local v missing=""
  for v in DOZO_ASC_KEY_ID DOZO_ASC_ISSUER_ID DOZO_ASC_KEY_P8 DOZO_APPLE_TEAM_ID; do
    [ -n "${!v:-}" ] || missing="$missing $v"
  done
  if [ -n "$missing" ]; then
    say "$1 skipped: not set:$missing (README, Release)"
    return 1
  fi
  [[ "$DOZO_ASC_KEY_ID" =~ ^[A-Z0-9]{10}$ ]] || die "DOZO_ASC_KEY_ID is not a 10-character key id"
  [[ "$DOZO_APPLE_TEAM_ID" =~ ^[A-Z0-9]{10}$ ]] || die "DOZO_APPLE_TEAM_ID is not a 10-character team id"
  [[ "$DOZO_ASC_ISSUER_ID" =~ ^[0-9a-fA-F-]{36}$ ]] || die "DOZO_ASC_ISSUER_ID is not an issuer id (a UUID)"
}

# The key in a private directory of this run, where xcodebuild takes it by path and altool finds it
# as private_keys/AuthKey_<id>.p8 from its working directory. DOZO_ASC_KEY_P8 is a path or the
# file's base64 text. The directory goes on exit (on_exit).
asc_key() {
  KEYDIR=$(umask 077 && mktemp -d "$OUT/asc.XXXXXX")
  ASC_KEY="$KEYDIR/private_keys/AuthKey_$DOZO_ASC_KEY_ID.p8"
  ( umask 077
    mkdir "$KEYDIR/private_keys"
    if [ -f "$DOZO_ASC_KEY_P8" ]; then cp "$DOZO_ASC_KEY_P8" "$ASC_KEY"
    else printf '%s' "$DOZO_ASC_KEY_P8" | base64 --decode >"$ASC_KEY" 2>/dev/null || true; fi )
  [ "$(head -c 27 "$ASC_KEY" 2>/dev/null)" = "-----BEGIN PRIVATE KEY-----" ] \
    || die "DOZO_ASC_KEY_P8 is neither a .p8 file nor its base64 text"
}

# What archive needs before it signs, none of it with a secret: CocoaPods, the generated project
# with its pods, the build number. Other people's code runs here (config plugins, podspecs).
prepare() {
  xcrun --find xcodebuild >/dev/null 2>&1 || die "Xcode not found"
  cocoapods
  native_project
  set_build_number "$NUMBER"
  echo "${DOZO_IOS_VERSION:-} $NUMBER" >"$OUT/prepared"
}

# DOZO_IOS_PREPARED=1: only for the build `prepare` was run for.
prepared() {
  [ "${DOZO_IOS_PREPARED:-}" = 1 ] || return 1
  [ "$(cat "$OUT/prepared" 2>/dev/null)" = "${DOZO_IOS_VERSION:-} $NUMBER" ] \
    || die "DOZO_IOS_PREPARED=1, but .build was not prepared for this version and build number (run prepare with the same DOZO_IOS_VERSION and DOZO_IOS_BUILD_NUMBER)"
}

# A signed Release archive, exported as an .ipa for the App Store. Xcode creates and renews the
# certificate and profiles itself through the API key (-allowProvisioningUpdates); the key needs
# the App Manager or Admin role. Every build needs a higher build number than the last upload.
archive() {
  local number="$NUMBER"
  local auth=() sign=() export_signing ipa
  asc_key
  if [ -n "${DOZO_IOS_KEYCHAIN:-}" ]; then
    # No signing setting and no key on the command line: each target carries its own profile, and
    # without -allowProvisioningUpdates Xcode can create neither a certificate nor a profile.
    manual_signing
    export_signing="<key>signingStyle</key><string>manual</string><key>signingCertificate</key><string>$SIGN_SHA1</string><key>provisioningProfiles</key><dict>$(
      awk -F '\t' '{ printf "<key>%s</key><string>%s</string>", $1, $2 }' "$PROFILES/names")</dict>"
  else
    keychains
    sign=(DEVELOPMENT_TEAM="$DOZO_APPLE_TEAM_ID" CODE_SIGN_STYLE=Automatic)
    auth=(-allowProvisioningUpdates -authenticationKeyPath "$ASC_KEY"
      -authenticationKeyID "$DOZO_ASC_KEY_ID" -authenticationKeyIssuerID "$DOZO_ASC_ISSUER_ID")
    export_signing='<key>signingStyle</key><string>automatic</string>'
  fi
  rm -rf "$OUT/Dozo.xcarchive" "$OUT/ipa"
  say "xcodebuild archive (build number $number): the log is $OUT/archive.log"
  HOME="${XCODE_HOME:-$HOME}" xcodebuild archive -workspace "$APP/ios/Dozo.xcworkspace" -scheme Dozo -configuration Release \
    -destination "generic/platform=iOS" -archivePath "$OUT/Dozo.xcarchive" \
    -derivedDataPath "$OUT/derived" -clonedSourcePackagesDirPath "$OUT/derived/SourcePackages" \
    CLANG_MODULE_CACHE_PATH="$OUT/derived/ModuleCache.noindex" COMPILER_INDEX_STORE_ENABLE=NO \
    CURRENT_PROJECT_VERSION="$number" ${sign[@]+"${sign[@]}"} \
    ${auth[@]+"${auth[@]}"} >"$OUT/archive.log" 2>&1 || die "xcodebuild archive failed ($OUT/archive.log)"
  store_archive_fields "$number"
  printf '%s\n' '<?xml version="1.0" encoding="UTF-8"?>' \
    '<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">' \
    '<plist version="1.0"><dict>' \
    '<key>method</key><string>app-store-connect</string>' \
    '<key>destination</key><string>export</string>' \
    "<key>teamID</key><string>$DOZO_APPLE_TEAM_ID</string>" \
    "$export_signing" \
    '</dict></plist>' >"$OUT/ExportOptions.plist"
  HOME="${XCODE_HOME:-$HOME}" xcodebuild -exportArchive -archivePath "$OUT/Dozo.xcarchive" -exportPath "$OUT/ipa" \
    -exportOptionsPlist "$OUT/ExportOptions.plist" ${auth[@]+"${auth[@]}"} >"$OUT/export.log" 2>&1 \
    || die "xcodebuild -exportArchive failed ($OUT/export.log)"
  ipa=$(find "$OUT/ipa" -name '*.ipa' | head -n 1)
  [ -n "$ipa" ] || die "the export left no .ipa ($OUT/export.log)"
  say "ipa: $ipa ($(du -sh "$ipa" | cut -f1)), build number $number"
}

# The archived app and its extensions carry this build number (prebuild writes the config's
# buildNumber as a literal, which CURRENT_PROJECT_VERSION does not override) and the store flag.
store_archive_fields() {
  local plist found=0
  while IFS= read -r -d '' plist; do
    found=1
    [ "$(/usr/libexec/PlistBuddy -c 'Print :CFBundleVersion' "$plist")" = "$1" ] \
      || die "$plist: CFBundleVersion is not the build number $1"
    [ -z "${DOZO_IOS_VERSION:-}" ] \
      || [ "$(/usr/libexec/PlistBuddy -c 'Print :CFBundleShortVersionString' "$plist")" = "$DOZO_IOS_VERSION" ] \
      || die "$plist: CFBundleShortVersionString is not the version $DOZO_IOS_VERSION"
  done < <(find "$OUT/Dozo.xcarchive/Products/Applications" -maxdepth 4 \( -path '*.app/Info.plist' -o -path '*.appex/Info.plist' \) -print0)
  [ "$found" = 1 ] || die "no Info.plist in the archive"
  [ "$EXPO_PUBLIC_DOZO_STORE_BUILD" = 1 ] || die "the archive was not bundled as the store build"
}

# Signing reads the login keychain from $HOME/Library/Keychains, and HOME is the toolchain's here:
# a link to the user's own keychains lets codesign find the certificate. Nothing is copied.
keychains() {
  local link="$TC/home/Library/Keychains"
  [ -n "$HOST_HOME" ] && [ -d "$HOST_HOME/Library/Keychains" ] || die "no keychains in $HOST_HOME/Library/Keychains"
  [ -L "$link" ] || [ ! -e "$link" ] || die "$link exists and is not a link: move it away"
  mkdir -p "$TC/home/Library"
  ln -sfn "$HOST_HOME/Library/Keychains" "$link"
}

# Signing on a machine that is not the owner's Mac (DOZO_IOS_KEYCHAIN). Xcode finds a signing
# identity through the keychain search list of the HOME it runs with, and under the HOME of the
# build's own (seal) that list is empty and cannot be set: a macOS runner showed it, where only a
# keychain on the user's own list, with xcodebuild running under the user's own HOME, signed. So
# the keychain goes first on the user's list for the length of the build (on_exit puts the list
# back) and xcodebuild archives and exports with that HOME; the build stops here, before any
# profile is asked for, unless that list shows the certificate as a valid identity. Each target that
# is signed with a profile (ios-signing.rb names them from the generated project) gets an App Store
# profile from App Store Connect, made with the certificate in the keychain (ios-release.mjs); a
# profile carries what its app id has in the developer portal (push, the app group). The profiles
# go where Xcode looks, under this HOME and the real one, and on_exit removes them.
manual_signing() {
  local kc="$DOZO_IOS_KEYCHAIN" pem serial ids home sub f identities count
  [ -f "$kc" ] || die "DOZO_IOS_KEYCHAIN is not a keychain file"
  pem=$(security find-certificate -c Distribution -p "$kc" 2>/dev/null) || pem=""
  # `|| true`: with nothing to read openssl fails, and the line below is what says so.
  serial=$(openssl x509 -noout -serial 2>/dev/null <<<"$pem" | cut -d= -f2) || true
  # The certificate's SHA-1 is the identity Xcode signs with: a team's certificates share their name
  # ("Apple Distribution", or "iPhone Distribution" for an older one), the hash names this one.
  SIGN_SHA1=$(openssl x509 -noout -fingerprint -sha1 2>/dev/null <<<"$pem" | cut -d= -f2 | tr -d :) || true
  [ -n "$serial" ] && [[ "$SIGN_SHA1" =~ ^[0-9A-F]{40}$ ]] || die "DOZO_IOS_KEYCHAIN holds no distribution certificate"
  [ -n "$HOST_HOME" ] || die "HOME is not set, so there is no keychain search list to put DOZO_IOS_KEYCHAIN on"
  SEARCH_BEFORE=$(HOME="$HOST_HOME" security list-keychains -d user | tr -d '"' | tr '\n' ' ')
  [ -n "${SEARCH_BEFORE// /}" ] || SEARCH_BEFORE=" "
  # shellcheck disable=SC2086 # one argument per keychain; their paths have no spaces
  HOME="$HOST_HOME" security list-keychains -d user -s "$kc" $SEARCH_BEFORE >/dev/null \
    || die "cannot put DOZO_IOS_KEYCHAIN on the keychain search list"
  XCODE_HOME=$HOST_HOME
  identities=$(HOME="$HOST_HOME" security find-identity -v -p codesigning 2>/dev/null) || identities=""
  count=$(sed -n 's/^ *\([0-9][0-9]*\) valid identities found$/\1/p' <<<"$identities" | tail -n 1)
  grep -q "^ *[0-9][0-9]*) $SIGN_SHA1 " <<<"$identities" \
    || die "xcodebuild will not find the signing identity $SIGN_SHA1: the keychain search list shows ${count:-0} valid signing identities, not this one"
  say "signing identity $SIGN_SHA1: valid on the keychain search list (${count:-0} valid identities)"
  PROFILES="$OUT/profiles"
  rm -rf "$PROFILES"; mkdir -p "$PROFILES"; : >"$PROFILES/installed"
  ruby "$HERE/ios-signing.rb" "$APP/ios/Dozo.xcodeproj" list >"$PROFILES/targets" \
    || die "cannot read the targets of the generated project"
  ids=$(cut -f2 "$PROFILES/targets" | sort -u | tr '\n' ' ')
  say "signing by hand: $(wc -l <"$PROFILES/targets" | tr -d ' ') targets ($ids)"
  # shellcheck disable=SC2086 # one argument per bundle id
  DOZO_ASC_KEY_P8="$ASC_KEY" node "$HERE/ios-release.mjs" profiles "$serial" "$PROFILES" $ids >"$PROFILES/names" \
    || die "no App Store profile for every target (the line above says why)"
  for home in "$HOST_HOME" "$HOME"; do
    [ -n "$home" ] || continue
    for sub in "Library/MobileDevice/Provisioning Profiles" "Library/Developer/Xcode/UserData/Provisioning Profiles"; do
      mkdir -p "$home/$sub"
      for f in "$PROFILES"/*.mobileprovision; do
        cp "$f" "$home/$sub/"; echo "$home/$sub/$(basename "$f")" >>"$PROFILES/installed"
      done
    done
  done
  ruby "$HERE/ios-signing.rb" "$APP/ios/Dozo.xcodeproj" set "$DOZO_APPLE_TEAM_ID" "$SIGN_SHA1" "$PROFILES/names" \
    || die "cannot set the profiles in the generated project"
}

# Sets the build number in every generated Info.plist (the app and each extension) before the
# archive, so each upload is higher than the last.
set_build_number() {
  local plist
  while IFS= read -r -d '' plist; do
    /usr/libexec/PlistBuddy -c "Print :CFBundleVersion" "$plist" >/dev/null 2>&1 || continue
    /usr/libexec/PlistBuddy -c "Set :CFBundleVersion $1" "$plist"
  done < <(find "$APP/ios" -name Info.plist -not -path '*/Pods/*' -not -path '*/build/*' -print0)
}

# Uploads the exported .ipa to App Store Connect; it shows in TestFlight once Apple has processed it.
upload() {
  local ipa
  ipa=$(find "$OUT/ipa" -name '*.ipa' 2>/dev/null | head -n 1)
  [ -n "$ipa" ] || die "no .ipa in $OUT/ipa: run archive first"
  asc_key
  say "uploading $(basename "$ipa"): the log is $OUT/upload.log"
  ( cd "$KEYDIR" && xcrun altool --upload-app -f "$ipa" -t ios \
    --apiKey "$DOZO_ASC_KEY_ID" --apiIssuer "$DOZO_ASC_ISSUER_ID" ) >"$OUT/upload.log" 2>&1 \
    || die "altool --upload-app failed ($OUT/upload.log)"
  say "uploaded: processing in App Store Connect takes a few minutes before TestFlight lists it"
}

clean() {
  local udid
  udid=$(xcrun simctl list devices 2>/dev/null | sed -n "s/^ *$DEVICE_NAME (\([0-9A-F-]*\)).*/\1/p" | head -n 1)
  if [ -n "$udid" ]; then
    xcrun simctl shutdown "$udid" 2>/dev/null || true
    xcrun simctl delete "$udid"
  fi
  rm -rf "$OUT"
  say "clean: build output and the \"$DEVICE_NAME\" simulator removed; .toolchain kept ($(du -sh "$TC" 2>/dev/null | cut -f1))"
}

case "${1:-}" in
  check) preflight; mkdir -p "$OUT"; timed stage; seal; toolchain; version; timed deps; check_config; say "check PASS" ;;
  sim) preflight; mkdir -p "$OUT"; timed stage; seal; toolchain; version; timed deps; check_config; timed build; say "sim PASS" ;;
  prepare) export DOZO_MOBILE_STORE_BUILD=1; preflight; mkdir -p "$OUT"; timed stage; seal; toolchain; version; timed deps; check_config; timed prepare; say "prepare PASS" ;;
  archive) asc_credentials archive || exit 0; export DOZO_MOBILE_STORE_BUILD=1; preflight; mkdir -p "$OUT"
    if prepared; then seal; else timed stage; seal; toolchain; version; timed deps; check_config; timed prepare; fi
    timed archive; say "archive PASS" ;;
  upload) asc_credentials upload || exit 0; preflight; mkdir -p "$OUT"; upload; say "upload PASS" ;;
  clean) clean ;;
  *) echo "usage: $0 check|sim|prepare|archive|upload|clean" >&2; exit 64 ;;
esac

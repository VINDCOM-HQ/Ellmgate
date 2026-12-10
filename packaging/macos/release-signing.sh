#!/bin/sh
set -eu
umask 022

DEVELOPER_ID_LEAF_OID=1.2.840.113635.100.6.1.13
TEAM_PATTERN='^[A-Z0-9]{10}$'
BIN_LOCATION="/Library/Application Support/ellmgate/bin"
DAEMON_PREFIX=ai.vindcom.ellmgate.
BINARIES="ellmgate-engine:au.com.ellmgate.engine
ellmgate-tui:au.com.ellmgate.tui
ellmgate-netproxy:au.com.ellmgate.netproxy
ellmgate-keychain-helper:com.vindcom.ellmgate.keychain-helper
ellmgate-logdir:au.com.ellmgate.logdir"

usage() {
  printf 'usage: release-signing.sh sign-payload --keychain KEYCHAIN --identity IDENTITY --team TEAM --entitlements PLIST [--machine-services DIR] APP BIN_DIRECTORY\n' >&2
  printf '       release-signing.sh verify-pkg --team TEAM PKG\n' >&2
  exit 2
}

fail() {
  printf 'release-signing.sh: %s\n' "$1" >&2
  exit 1
}

release_requirement() {
  printf 'anchor apple generic and certificate leaf[field.%s] /* exists */ and certificate leaf[subject.OU] = "%s"' \
    "$DEVELOPER_ID_LEAF_OID" "$TEAM"
}

code_detail() {
  codesign -dv -- "$1" 2>&1 | sed -n "s/^$2=//p"
}

verify_code() {
  codesign --verify --strict "-R=$(release_requirement)" -- "$1" || fail "$1 does not satisfy the release team requirement"
  signed_team=$(code_detail "$1" TeamIdentifier)
  [ "$signed_team" = "$TEAM" ] || fail "$1 is signed by team '$signed_team', expected $TEAM"
  signed_identifier=$(code_detail "$1" Identifier)
  [ "$signed_identifier" = "$2" ] || fail "$1 has identifier '$signed_identifier', expected $2"
  codesign -dv -- "$1" 2>&1 | grep -q 'flags=.*(runtime)' || fail "$1 is not signed with the hardened runtime"
}

verify_binaries() {
  printf '%s\n' "$BINARIES" | while IFS=: read -r name identifier; do
    binary="$1/$name"
    if [ ! -f "$binary" ] || [ -L "$binary" ]; then
      fail "$name is missing from $1"
    fi
    verify_code "$binary" "$identifier"
    printf 'verified %s as %s, team %s\n' "$name" "$identifier" "$TEAM"
  done
}

machine_services() {
  for daemon in "$1"/ai.vindcom.ellmgate.*.plist; do
    [ -f "$daemon" ] || continue
    label=$(basename "$daemon" .plist)
    printf '%s:%s\n' "ellmgate-${label#ai.vindcom.ellmgate.}" "$label"
  done
}

verify_daemon() {
  label=$(basename "$1" .plist)
  [ ! -L "$1" ] || fail "machine service $label is a link"
  plutil -lint "$1" >/dev/null || fail "machine service $label is not a valid property list"
  [ "$(/usr/libexec/PlistBuddy -c 'Print :Label' "$1" 2>/dev/null)" = "$label" ] ||
    fail "machine service $label must have the Label $label"
  [ "$(/usr/libexec/PlistBuddy -c 'Print :ProgramArguments:0' "$1" 2>/dev/null)" = "$BIN_LOCATION/ellmgate-${label#"$DAEMON_PREFIX"}" ] ||
    fail "machine service $label must start $BIN_LOCATION/ellmgate-${label#"$DAEMON_PREFIX"}"
}

verify_machine_services() {
  for daemon in "$2"/"$DAEMON_PREFIX"*.plist; do
    [ -e "$daemon" ] || [ -L "$daemon" ] || continue
    verify_daemon "$daemon"
  done
  machine_services "$2" | while IFS=: read -r name identifier; do
    binary="$1/$name"
    if [ ! -f "$binary" ] || [ -L "$binary" ]; then
      fail "$name is missing from $1"
    fi
    verify_code "$binary" "$identifier"
    printf 'verified %s as %s, team %s\n' "$name" "$identifier" "$TEAM"
  done
}

verify_edition_services() {
  edition=$("$1/ellmgate-engine" edition) || fail "the engine in the pkg does not report its edition"
  case $edition in
    enterprise)
      [ -n "$(machine_services "$2")" ] || fail "the Enterprise pkg carries no machine services"
      machine_services "$2" | while IFS=: read -r name identifier; do
        [ -f "$1/$name" ] && [ ! -L "$1/$name" ] || fail "the Enterprise pkg has no $name for its $identifier daemon"
      done
      ;;
    community)
      [ -z "$(machine_services "$2")" ] || fail "the Community pkg must not carry machine services"
      ;;
    *) fail "the engine in the pkg reports an unknown edition '$edition'" ;;
  esac
  printf 'verified the %s machine services\n' "$edition"
}

bundle_identifier() {
  /usr/libexec/PlistBuddy -c 'Print :CFBundleIdentifier' "$1/Contents/Info.plist"
}

check_team() {
  printf '%s' "$TEAM" | grep -Eq "$TEAM_PATTERN" || fail "--team must be a ten-character Apple team ID"
}

sign_code() {
  codesign --force --options runtime --timestamp --keychain "$KEYCHAIN" --sign "$IDENTITY" "$@"
}

sign_nested_code() {
  main_executable="$1/Contents/MacOS/$(/usr/libexec/PlistBuddy -c 'Print :CFBundleExecutable' "$1/Contents/Info.plist")"
  find "$1/Contents" -depth -type f ! -path "$main_executable" -print | while IFS= read -r file; do
    if file -b "$file" | grep -q 'Mach-O'; then
      sign_code -- "$file"
    fi
  done
  find "$1/Contents" -depth -type d \( -name '*.framework' -o -name '*.app' -o -name '*.appex' -o -name '*.xpc' \
    -o -name '*.bundle' -o -name '*.plugin' \) -print | while IFS= read -r bundle; do
    sign_code -- "$bundle"
  done
}

sign_payload() {
  KEYCHAIN=
  IDENTITY=
  TEAM=
  ENTITLEMENTS=
  MACHINE_SERVICES=
  while [ "$#" -ge 2 ]; do
    case $1 in
      --machine-services) MACHINE_SERVICES=$2 ;;
      --keychain) KEYCHAIN=$2 ;;
      --identity) IDENTITY=$2 ;;
      --team) TEAM=$2 ;;
      --entitlements) ENTITLEMENTS=$2 ;;
      --*) usage ;;
      *) break ;;
    esac
    shift 2
  done
  [ "$#" -eq 2 ] || usage
  APP=$1
  BIN_DIRECTORY=$2
  check_team
  [ -f "$KEYCHAIN" ] || fail "--keychain must be a keychain file"
  [ -n "$IDENTITY" ] || fail "--identity must name the Developer ID Application identity"
  [ -f "$ENTITLEMENTS" ] || fail "--entitlements must be a property list"
  if [ ! -d "$APP" ] || [ -L "$APP" ] || [ ! -f "$APP/Contents/Info.plist" ]; then
    fail "APP must be an app bundle"
  fi
  [ -d "$BIN_DIRECTORY" ] || fail "BIN_DIRECTORY must be a folder"

  printf '%s\n' "$BINARIES" | while IFS=: read -r name identifier; do
    binary="$BIN_DIRECTORY/$name"
    if [ ! -f "$binary" ] || [ -L "$binary" ]; then
      fail "$name is missing from $BIN_DIRECTORY"
    fi
    sign_code --identifier "$identifier" -- "$binary"
  done
  verify_binaries "$BIN_DIRECTORY"
  if [ -n "$MACHINE_SERVICES" ]; then
    if [ ! -d "$MACHINE_SERVICES" ] || [ -L "$MACHINE_SERVICES" ]; then
      fail "--machine-services must be a folder"
    fi
    machine_services "$MACHINE_SERVICES" | while IFS=: read -r name identifier; do
      binary="$MACHINE_SERVICES/$name"
      if [ ! -f "$binary" ] || [ -L "$binary" ]; then
        fail "$name is missing from $MACHINE_SERVICES"
      fi
      sign_code --identifier "$identifier" -- "$binary"
    done
    verify_machine_services "$MACHINE_SERVICES" "$MACHINE_SERVICES"
  fi

  sign_nested_code "$APP"
  sign_code --entitlements "$ENTITLEMENTS" -- "$APP"
  codesign --verify --deep --strict --verbose=2 -- "$APP"
  verify_code "$APP" "$(bundle_identifier "$APP")"
  printf 'verified %s, team %s\n' "$APP" "$TEAM"
}

verify_pkg() {
  TEAM=
  while [ "$#" -ge 2 ]; do
    case $1 in
      --team) TEAM=$2 ;;
      --*) usage ;;
      *) break ;;
    esac
    shift 2
  done
  [ "$#" -eq 1 ] || usage
  PKG=$1
  check_team
  [ -f "$PKG" ] || fail "PKG must be a file"

  signature=$(pkgutil --check-signature "$PKG") || fail "$PKG is not signed"
  printf '%s\n' "$signature"
  printf '%s\n' "$signature" | grep -q 'signed by a developer certificate issued by Apple for distribution' ||
    fail "$PKG is not signed with a Developer ID Installer certificate"
  printf '%s\n' "$signature" | grep -Eq "Developer ID Installer: .* \\($TEAM\\)" ||
    fail "$PKG is not signed by team $TEAM"
  xcrun stapler validate "$PKG"
  assessment=$(spctl --assess -vvv --type install "$PKG" 2>&1) || fail "Gatekeeper rejects $PKG: $assessment"
  printf '%s\n' "$assessment"
  printf '%s\n' "$assessment" | grep -q 'source=Notarized Developer ID' || fail "$PKG is not notarised"

  WORK=$(mktemp -d "${TMPDIR:-/tmp}/ellmgate-pkg-verify.XXXXXX")
  trap 'rm -rf "$WORK"' EXIT HUP INT TERM
  pkgutil --expand-full "$PKG" "$WORK/expanded"
  APP="$WORK/expanded/app.pkg/Payload/Ellmgate.app"
  [ -d "$APP" ] || fail "the pkg holds no Ellmgate.app"
  codesign --verify --deep --strict --verbose=2 -- "$APP"
  verify_code "$APP" "$(bundle_identifier "$APP")"
  app_assessment=$(spctl --assess -vvv --type execute "$APP" 2>&1) || fail "Gatekeeper rejects Ellmgate.app: $app_assessment"
  printf '%s\n' "$app_assessment"
  printf '%s\n' "$app_assessment" | grep -q 'source=Notarized Developer ID' || fail "Ellmgate.app is not notarised"
  verify_binaries "$WORK/expanded/engine.pkg/Payload"
  verify_machine_services "$WORK/expanded/engine.pkg/Payload" "$WORK/expanded/engine.pkg/Payload/launchd"
  verify_edition_services "$WORK/expanded/engine.pkg/Payload" "$WORK/expanded/engine.pkg/Payload/launchd"
}

[ "$#" -ge 1 ] || usage
COMMAND=$1
shift
case $COMMAND in
  sign-payload) sign_payload "$@" ;;
  verify-pkg) verify_pkg "$@" ;;
  *) usage ;;
esac

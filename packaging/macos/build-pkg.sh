#!/bin/sh
set -eu
umask 022

APP_IDENTIFIER=ai.vindcom.ellmgate.app
ENGINE_IDENTIFIER=ai.vindcom.ellmgate.engine
BIN_LOCATION="/Library/Application Support/ellmgate/bin"
VERSION_PATTERN='^[0-9]+\.[0-9]+\.[0-9]+(-[0-9A-Za-z.-]+)?(\+[0-9A-Za-z.-]+)?$'
DAEMON_PREFIX=ai.vindcom.ellmgate.
SERVICE_NAME_PATTERN='^[a-z0-9]+(-[a-z0-9]+)*$'

usage() {
  printf 'usage: build-pkg.sh --app APP --engine ENGINE --tui TUI --netproxy NETPROXY --keychain-helper HELPER --logdir-helper LOGDIR [--seed FILE] [--machine-services-dir DIR] VERSION OUTPUT_PKG\n' >&2
  exit 2
}

fail() {
  printf 'build-pkg.sh: %s\n' "$1" >&2
  exit 2
}

APP=
ENGINE=
TUI=
NETPROXY=
KEYCHAIN_HELPER=
LOGDIR_HELPER=
SEED=
MACHINE_SERVICES=
while [ "$#" -ge 2 ]; do
  case $1 in
    --app) APP=$2 ;;
    --engine) ENGINE=$2 ;;
    --tui) TUI=$2 ;;
    --netproxy) NETPROXY=$2 ;;
    --keychain-helper) KEYCHAIN_HELPER=$2 ;;
    --logdir-helper) LOGDIR_HELPER=$2 ;;
    --seed) SEED=$2 ;;
    --machine-services-dir) MACHINE_SERVICES=$2 ;;
    --*) usage ;;
    *) break ;;
  esac
  shift 2
done

[ "$#" -eq 2 ] || usage
VERSION=$1
OUTPUT=$2

printf '%s' "$VERSION" | grep -Eq "$VERSION_PATTERN" || fail "VERSION must be a SemVer 2.0.0 version"

if [ -z "$APP" ] || [ ! -d "$APP" ] || [ -L "$APP" ] || [ ! -f "$APP/Contents/Info.plist" ]; then
  fail "--app must be an app bundle"
fi
for binary in "$ENGINE" "$TUI" "$NETPROXY" "$KEYCHAIN_HELPER" "$LOGDIR_HELPER"; do
  if [ -z "$binary" ] || [ ! -f "$binary" ] || [ -L "$binary" ]; then
    fail "--engine, --tui, --netproxy, --keychain-helper and --logdir-helper must be regular files"
  fi
done

SOURCE_DIRECTORY=$(cd "$(dirname "$0")" && pwd -P)
COMMON_DIRECTORY=$(cd "$SOURCE_DIRECTORY/../mdm/common" && pwd -P)
NOTICES="$SOURCE_DIRECTORY/../../packages/desktop/src-tauri/THIRD_PARTY_NOTICES.txt"
LICENCE="$SOURCE_DIRECTORY/../../packages/desktop/src-tauri/installer/licence.txt"
RESOURCES="$SOURCE_DIRECTORY/resources"

STAGE=$(mktemp -d "${TMPDIR:-/tmp}/ellmgate-pkg.XXXXXX")
trap 'rm -rf "$STAGE"' EXIT HUP INT TERM
mkdir "$STAGE/app-root" "$STAGE/bin-root" "$STAGE/scripts"

ditto "$APP" "$STAGE/app-root/Ellmgate.app"
install -m 0755 "$ENGINE" "$STAGE/bin-root/ellmgate-engine"
install -m 0755 "$TUI" "$STAGE/bin-root/ellmgate-tui"
install -m 0755 "$NETPROXY" "$STAGE/bin-root/ellmgate-netproxy"
install -m 0755 "$KEYCHAIN_HELPER" "$STAGE/bin-root/ellmgate-keychain-helper"
install -m 0755 "$LOGDIR_HELPER" "$STAGE/bin-root/ellmgate-logdir"
install -m 0644 "$NOTICES" "$STAGE/bin-root/THIRD_PARTY_NOTICES.txt"

install -m 0755 "$SOURCE_DIRECTORY/scripts/preinstall" "$STAGE/scripts/preinstall"
install -m 0755 "$SOURCE_DIRECTORY/scripts/postinstall" "$STAGE/scripts/postinstall"
install -m 0644 "$SOURCE_DIRECTORY/stop-engines.sh" "$STAGE/scripts/stop-engines.sh"
install -m 0644 "$SOURCE_DIRECTORY/machine-services.sh" "$STAGE/scripts/machine-services.sh"
install -m 0755 "$COMMON_DIRECTORY/ellmgate-enrollment-policy.sh" "$STAGE/scripts/ellmgate-enrollment-policy.sh"
install -m 0755 "$COMMON_DIRECTORY/ellmgate-log-folder.sh" "$STAGE/scripts/ellmgate-log-folder.sh"
if [ -n "$SEED" ]; then
  /bin/sh "$COMMON_DIRECTORY/ellmgate-enrollment-policy.sh" render --from-file "$SEED" >/dev/null
  install -m 0644 "$SEED" "$STAGE/scripts/enrollment-policy.conf"
fi

if [ -n "$MACHINE_SERVICES" ]; then
  if [ ! -d "$MACHINE_SERVICES" ] || [ -L "$MACHINE_SERVICES" ]; then
    fail "--machine-services-dir must be a folder"
  fi
  for daemon in "$MACHINE_SERVICES"/"$DAEMON_PREFIX"*.plist; do
    [ -f "$daemon" ] || continue
    label=$(basename "$daemon" .plist)
    name=${label#"$DAEMON_PREFIX"}
    printf '%s' "$name" | grep -Eq "$SERVICE_NAME_PATTERN" || fail "machine service $label has an invalid name"
    service_binary="$MACHINE_SERVICES/ellmgate-$name"
    if [ ! -f "$service_binary" ] || [ -L "$service_binary" ]; then
      fail "machine service $label has no ellmgate-$name binary beside it"
    fi
    plutil -lint "$daemon" >/dev/null || fail "machine service $label is not a valid property list"
    [ "$(/usr/libexec/PlistBuddy -c 'Print :Label' "$daemon" 2>/dev/null)" = "$label" ] ||
      fail "machine service $label must have the Label $label"
    [ "$(/usr/libexec/PlistBuddy -c 'Print :ProgramArguments:0' "$daemon" 2>/dev/null)" = "$BIN_LOCATION/ellmgate-$name" ] ||
      fail "machine service $label must start $BIN_LOCATION/ellmgate-$name"
    mkdir -p "$STAGE/bin-root/launchd"
    install -m 0755 "$service_binary" "$STAGE/bin-root/ellmgate-$name"
    install -m 0644 "$daemon" "$STAGE/bin-root/launchd/$label.plist"
  done
fi

pkgbuild --analyze --root "$STAGE/app-root" "$STAGE/app-component.plist"
index=0
while /usr/libexec/PlistBuddy -c "Print :$index:RootRelativeBundlePath" "$STAGE/app-component.plist" >/dev/null 2>&1; do
  /usr/libexec/PlistBuddy -c "Set :$index:BundleIsRelocatable false" "$STAGE/app-component.plist"
  index=$((index + 1))
done

pkgbuild --root "$STAGE/bin-root" \
  --scripts "$STAGE/scripts" \
  --identifier "$ENGINE_IDENTIFIER" \
  --version "$VERSION" \
  --install-location "$BIN_LOCATION" \
  --ownership recommended \
  "$STAGE/engine.pkg"

pkgbuild --root "$STAGE/app-root" \
  --component-plist "$STAGE/app-component.plist" \
  --identifier "$APP_IDENTIFIER" \
  --version "$VERSION" \
  --install-location /Applications \
  --ownership recommended \
  "$STAGE/app.pkg"

mkdir "$STAGE/resources"
install -m 0644 "$RESOURCES/welcome.txt" "$STAGE/resources/welcome.txt"
install -m 0644 "$LICENCE" "$STAGE/resources/licence.txt"
for background in background background-darkAqua; do
  tiffutil -cathidpicheck "$RESOURCES/$background.png" "$RESOURCES/$background@2x.png" -out "$STAGE/resources/$background.tiff"
done
sed "s/@ELLMGATE_VERSION@/$VERSION/g" "$SOURCE_DIRECTORY/distribution.xml" >"$STAGE/distribution.xml"

productbuild --distribution "$STAGE/distribution.xml" \
  --resources "$STAGE/resources" \
  --package-path "$STAGE" \
  "$OUTPUT"

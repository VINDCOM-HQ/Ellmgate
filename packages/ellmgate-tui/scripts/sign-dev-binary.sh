#!/bin/sh
set -eu

BINARY="${1:-}"
IDENTIFIER="${2:-au.com.ellmgate.tui}"
SIGNING_IDENTITY="Developer ID Application"

[ -n "$BINARY" ] || exit 0
[ -f "$BINARY" ] || exit 0
[ "$(uname -s)" = "Darwin" ] || exit 0
command -v codesign >/dev/null 2>&1 || exit 0

if ! security find-identity -v -p codesigning 2>/dev/null | grep -q "$SIGNING_IDENTITY"; then
  echo "note: no \"$SIGNING_IDENTITY\" certificate found -- running with the default ad-hoc signature." >&2
  echo "      macOS will ask for the Keychain password again after every rebuild until one is installed." >&2
  exit 0
fi

codesign --force \
  --sign "$SIGNING_IDENTITY" \
  --identifier "$IDENTIFIER" \
  "$BINARY"

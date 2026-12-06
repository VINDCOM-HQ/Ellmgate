#!/usr/bin/env bash
set -euo pipefail

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
OUT="${1:-${HERE}/dist/ellmgate-keychain-helper}"

if [[ -z "${APPLE_SIGNING_IDENTITY:-}" ]]; then
  discovered="$(security find-identity -v -p codesigning 2>/dev/null \
    | sed -nE 's/.*"(Developer ID Application: .*)".*/\1/p' | head -1)"
  [[ -n "$discovered" ]] && APPLE_SIGNING_IDENTITY="$discovered"
fi

HELPER_ARCH="${ELLMGATE_HELPER_ARCH:-$(uname -m)}"
[[ "$HELPER_ARCH" == "arm64" ]] && SWIFT_TARGET="arm64-apple-macosx${MACOSX_DEPLOYMENT_TARGET:-12.0}"
[[ "$HELPER_ARCH" == "x86_64" ]] && SWIFT_TARGET="x86_64-apple-macosx${MACOSX_DEPLOYMENT_TARGET:-12.0}"

SIGN_IDENTIFIER="com.vindcom.ellmgate.keychain-helper"

: "${MACOSX_DEPLOYMENT_TARGET:=12.0}"
export MACOSX_DEPLOYMENT_TARGET

mkdir -p "$(dirname "$OUT")"

echo "Compiling keychain helper → ${OUT} (${HELPER_ARCH}, min macOS ${MACOSX_DEPLOYMENT_TARGET})"
xcrun swiftc -O ${SWIFT_TARGET:+-target "$SWIFT_TARGET"} \
  -framework Security -framework Foundation "${HERE}/main.swift" -o "$OUT"

if [[ -n "${APPLE_SIGNING_IDENTITY:-}" ]]; then
  echo "Codesigning with: ${APPLE_SIGNING_IDENTITY} (identifier: ${SIGN_IDENTIFIER})"
  codesign --force --timestamp --options runtime \
    --identifier "${SIGN_IDENTIFIER}" \
    --sign "${APPLE_SIGNING_IDENTITY}" \
    "$OUT"
  codesign --verify --strict --verbose=2 "$OUT"
  echo "Signed. Designated Requirement:"
  codesign -d -r- "$OUT" 2>&1 | sed -n 's/^designated => //p'
else
  echo "No APPLE_SIGNING_IDENTITY set — produced an UNSIGNED helper. Debug builds accept it (prompting once per rebuild); release builds reject it. To test a release build, sign it with the release Developer ID."
fi

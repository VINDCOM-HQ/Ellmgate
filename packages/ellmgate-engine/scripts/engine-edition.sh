#!/bin/sh
set -eu

ENGINE_DIR="$(cd "$(dirname "$0")/.." && pwd)"
ENTERPRISE_MANIFEST="$ENGINE_DIR/../../ee/engine-enterprise/Cargo.toml"

if [ -f "$ENTERPRISE_MANIFEST" ]; then
  BINARY="ellmgate-engine-enterprise"
  EDITION="enterprise"
else
  BINARY="ellmgate-engine"
  EDITION="community"
fi

COMMAND="${1:-}"
[ -n "$COMMAND" ] || exit 2
shift

if [ "$COMMAND" = "binary" ]; then
  echo "$BINARY"
  exit 0
fi

if [ "$COMMAND" = "edition" ]; then
  echo "$EDITION"
  exit 0
fi

if [ "$BINARY" = "ellmgate-engine-enterprise" ]; then
  exec cargo "$COMMAND" --manifest-path "$ENTERPRISE_MANIFEST" \
    --target-dir "${CARGO_TARGET_DIR:-$ENGINE_DIR/target}" --bin "$BINARY" "$@"
fi

exec cargo "$COMMAND" --manifest-path "$ENGINE_DIR/Cargo.toml" -p ellmgate-engine --bin "$BINARY" "$@"

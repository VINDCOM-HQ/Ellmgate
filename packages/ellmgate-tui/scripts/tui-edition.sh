#!/bin/sh
set -eu

TUI_DIR="$(cd "$(dirname "$0")/.." && pwd)"
ENTERPRISE_MANIFEST="$TUI_DIR/../../ee/ellmgate-tui-enterprise/Cargo.toml"

if [ -f "$ENTERPRISE_MANIFEST" ]; then
  BINARY="ellmgate-tui-enterprise"
else
  BINARY="ellmgate-tui"
fi

COMMAND="${1:-}"
[ -n "$COMMAND" ] || exit 2
shift

if [ "$COMMAND" = "binary" ]; then
  echo "$BINARY"
  exit 0
fi

if [ "$BINARY" = "ellmgate-tui-enterprise" ]; then
  exec cargo "$COMMAND" --manifest-path "$ENTERPRISE_MANIFEST" \
    --target-dir "${CARGO_TARGET_DIR:-$TUI_DIR/target}" --bin "$BINARY" "$@"
fi

exec cargo "$COMMAND" --manifest-path "$TUI_DIR/Cargo.toml" -p ellmgate-tui --bin "$BINARY" "$@"

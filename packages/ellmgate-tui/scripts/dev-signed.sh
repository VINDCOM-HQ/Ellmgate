#!/bin/sh
set -eu

SCRIPTS="$(cd "$(dirname "$0")" && pwd)"
cd "$SCRIPTS/.."

BINARY_NAME="$(sh "$SCRIPTS/tui-edition.sh" binary)"
BINARY="${CARGO_TARGET_DIR:-target}/debug/$BINARY_NAME"

sh "$SCRIPTS/tui-edition.sh" build
sh "$SCRIPTS/sign-dev-binary.sh" "$BINARY"

exec "$BINARY" "$@"

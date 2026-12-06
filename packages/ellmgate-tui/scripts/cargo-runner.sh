#!/bin/sh
set -eu

BINARY="${1:-}"
[ -n "$BINARY" ] || exit 2
shift

case "$(basename "$BINARY")" in
  ellmgate-tui | ellmgate-tui-enterprise)
    sh "$(dirname "$0")/sign-dev-binary.sh" "$BINARY" || true
    ;;
esac

exec "$BINARY" "$@"

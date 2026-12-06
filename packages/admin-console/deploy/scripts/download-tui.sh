#!/usr/bin/env bash
set -euo pipefail

case "${1:-}" in
  -h|--help)
    echo "Usage: download-tui.sh"
    echo "Ellmgate terminal client downloads are not published yet."
    exit 0
    ;;
esac

echo "Error: Ellmgate terminal client downloads are not published yet." >&2
echo "The legacy Bun CLI release assets this script used to fetch have been retired and are no longer available." >&2
echo "Use the Ellmgate Desktop app or the VS Code extension (which bundles the terminal client), or build packages/ellmgate-tui from source." >&2
exit 1

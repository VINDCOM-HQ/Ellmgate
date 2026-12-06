#!/bin/sh
set -eu

fail() {
  printf 'desktop-ui-digest: %s\n' "$1" >&2
  exit 1
}

case $# in
  1) DIST=$1 EXPECTED= ;;
  2) DIST=$1 EXPECTED=$2 ;;
  *)
    printf 'usage: desktop-ui-digest.sh DIST_DIR [EXPECTED_SHA256]\n' >&2
    exit 2
    ;;
esac

if [ "$#" -eq 2 ]; then
  printf '%s\n' "$EXPECTED" | grep -Eqx '[0-9a-f]{64}' || fail "the expected digest '$EXPECTED' is not a SHA-256"
fi
[ -d "$DIST" ] || fail "$DIST is not a folder"
[ -f "$DIST/index.html" ] || fail "$DIST holds no built Desktop web UI (no index.html)"
odd=$(cd "$DIST" && find . ! -type f ! -type d)
[ -z "$odd" ] || fail "$DIST holds entries that are neither files nor folders: $odd"
listing=$(cd "$DIST" && find . -type f -exec sha256sum {} +)
digest=$(printf '%s\n' "$listing" | LC_ALL=C sort | sha256sum | cut -d' ' -f1)
printf '%s\n' "$digest" | grep -Eqx '[0-9a-f]{64}' || fail "could not hash $DIST"

if [ "$#" -eq 1 ]; then
  printf '%s\n' "$digest"
  exit 0
fi
[ "$digest" = "$EXPECTED" ] || fail "$DIST has digest $digest, linux-desktop-ui recorded $EXPECTED"
printf 'desktop-ui-digest: %s matches %s\n' "$DIST" "$digest"

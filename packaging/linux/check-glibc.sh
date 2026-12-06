#!/bin/sh
set -eu

if [ "$#" -lt 2 ]; then
  printf 'usage: check-glibc.sh FLOOR BINARY...\n' >&2
  exit 2
fi
FLOOR=$1
shift

newest_glibc() {
  objdump -T "$1" | grep -o 'GLIBC_[0-9][0-9.]*' | sed 's/^GLIBC_//' | sort -uV | tail -n 1
}

for binary in "$@"; do
  needed=$(newest_glibc "$binary")
  [ -n "$needed" ] || {
    printf 'check-glibc: %s names no glibc symbol version\n' "$binary" >&2
    exit 1
  }
  highest=$(printf '%s\n%s\n' "$needed" "$FLOOR" | sort -V | tail -n 1)
  if [ "$highest" != "$FLOOR" ]; then
    printf 'check-glibc: %s needs glibc %s, newer than the declared floor %s\n' "$binary" "$needed" "$FLOOR" >&2
    exit 1
  fi
  printf 'check-glibc: %s needs glibc %s (floor %s)\n' "$binary" "$needed" "$FLOOR"
done

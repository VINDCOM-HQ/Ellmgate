#!/bin/sh
set -eu

if [ "$#" -lt 1 ]; then
  printf 'usage: check-static.sh BINARY...\n' >&2
  exit 2
fi

for binary in "$@"; do
  headers=$(readelf -lW "$binary") || {
    printf 'check-static: %s is not an ELF file readelf can read\n' "$binary" >&2
    exit 1
  }
  if printf '%s\n' "$headers" | grep -q 'Requesting program interpreter'; then
    printf 'check-static: %s names a program interpreter, so it is dynamically linked\n' "$binary" >&2
    exit 1
  fi
  if readelf -dW "$binary" | grep -q '(NEEDED)'; then
    printf 'check-static: %s needs shared libraries\n' "$binary" >&2
    exit 1
  fi
  printf 'check-static: %s is statically linked\n' "$binary"
done

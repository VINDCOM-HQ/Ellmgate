#!/bin/sh
set -eu

if [ "$#" -ne 2 ]; then
  printf 'usage: build-machine-services.sh "RUST_TARGET..." OUT_DIR\n' >&2
  exit 2
fi
ROOT=$(cd "$(dirname "$0")/../.." && pwd)
mkdir -p "$2"
for machine_service in "$ROOT"/ee/*/packaging/macos/build-machine-service.sh; do
  [ -f "$machine_service" ] || continue
  sh "$machine_service" "$1" "$2"
done

#!/bin/sh
set -eu

usage() {
  printf 'usage: build-logdir.sh RUST_TARGET OUT_DIR [--probe] [--selinux]\n' >&2
  exit 2
}

[ "$#" -ge 2 ] || usage
TARGET=$1
OUT=$2
shift 2
PROBE=no
SELINUX=no
for option in "$@"; do
  case $option in
    --probe) PROBE=yes ;;
    --selinux) SELINUX=yes ;;
    *) usage ;;
  esac
done

case $TARGET in
  *-unknown-linux-gnu) HELPER_TARGET=${TARGET%-gnu}-musl ;;
  *) usage ;;
esac

ROOT=$(cd "$(dirname "$0")/../.." && pwd)
SELINUX_SOURCES="$ROOT/packaging/linux/selinux"
MODULE=ellmgate_logdir

mkdir -p "$OUT"

helper_build=${CARGO_TARGET_DIR:-$ROOT/packages/logdir-rs/target}
(cd "$ROOT/packages/logdir-rs" && CARGO_TARGET_DIR="$helper_build" RUSTFLAGS="-C target-feature=+crt-static" cargo build --locked --release --target "$HELPER_TARGET" -p ellmgate-logdir)
install -m 0755 "$helper_build/$HELPER_TARGET/release/ellmgate-logdir" "$OUT/ellmgate-logdir"
sh "$ROOT/packaging/linux/check-static.sh" "$OUT/ellmgate-logdir"

if [ "$PROBE" = yes ]; then
  probe_target=${CARGO_TARGET_DIR:-$ROOT/packages/local-storage-rs/target}
  (cd "$ROOT/packages/local-storage-rs" && CARGO_TARGET_DIR="$probe_target" cargo build --locked --release --target "$TARGET" --no-default-features --example log-folder-probe)
  install -m 0755 "$probe_target/$TARGET/release/examples/log-folder-probe" "$OUT/log-folder-probe"
fi

if [ "$SELINUX" = yes ]; then
  work=$(mktemp -d)
  cp "$SELINUX_SOURCES/$MODULE.te" "$SELINUX_SOURCES/$MODULE.fc" "$work/"
  (cd "$work" && make -f /usr/share/selinux/devel/Makefile "$MODULE.pp")
  install -m 0644 "$work/$MODULE.pp" "$OUT/$MODULE.pp"
  rm -rf "$work"
fi

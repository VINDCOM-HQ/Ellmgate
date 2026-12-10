#!/bin/sh
set -eu

if [ "$#" -ne 2 ]; then
  printf 'usage: build-cli.sh RUST_TARGET OUT_DIR\n' >&2
  exit 2
fi
TARGET=$1
OUT=$2
ROOT=$(cd "$(dirname "$0")/../.." && pwd)
GLIBC_FLOOR=2.28

: "${CARGO_HOME:?CARGO_HOME must name the mounted Cargo home}"
: "${RUSTUP_HOME:?RUSTUP_HOME must name the mounted rustup home}"

if [ -z "${ELLMGATE_BUILD_TOOLS_READY:-}" ]; then
  if [ "$(id -u)" -ne 0 ]; then
    printf 'build-cli.sh: run it as root inside the build container\n' >&2
    exit 1
  fi
  dnf install -y --setopt=install_weak_deps=False gcc gcc-c++ make binutils pkgconf-pkg-config dbus-devel glibc-devel util-linux selinux-policy-devel
  owner_uid=$(stat -c %u "$ROOT")
  owner_gid=$(stat -c %g "$ROOT")
  builder_home=$(mktemp -d)
  chown "$owner_uid:$owner_gid" "$builder_home"
  ELLMGATE_BUILD_TOOLS_READY=1
  HOME=$builder_home
  export ELLMGATE_BUILD_TOOLS_READY HOME
  exec setpriv --reuid "$owner_uid" --regid "$owner_gid" --clear-groups sh "$ROOT/packaging/linux/build-cli.sh" "$TARGET" "$OUT"
fi

PATH="$CARGO_HOME/bin:$PATH"
export PATH

engine_binary=$(sh "$ROOT/packages/ellmgate-engine/scripts/engine-edition.sh" binary)
tui_binary=$(sh "$ROOT/packages/ellmgate-tui/scripts/tui-edition.sh" binary)

(cd "$ROOT/packages/ellmgate-engine" && CARGO_TARGET_DIR="$PWD/target" sh scripts/engine-edition.sh build --release --locked --target "$TARGET")
(cd "$ROOT/packages/sandbox-netproxy" && cargo build --locked --release --target "$TARGET" -p ellmgate-netproxy)
(cd "$ROOT/packages/ellmgate-tui" && CARGO_TARGET_DIR="$PWD/target" sh scripts/tui-edition.sh build --release --locked --target "$TARGET")
sh "$ROOT/packaging/linux/build-logdir.sh" "$TARGET" "$OUT" --selinux

mkdir -p "$OUT"
cp "$ROOT/packages/ellmgate-engine/target/$TARGET/release/$engine_binary" "$OUT/ellmgate-engine"
cp "$ROOT/packages/ellmgate-tui/target/$TARGET/release/$tui_binary" "$OUT/ellmgate-tui"
cp "$ROOT/packages/sandbox-netproxy/target/$TARGET/release/ellmgate-netproxy" "$OUT/ellmgate-netproxy"
chmod 0755 "$OUT/ellmgate-engine" "$OUT/ellmgate-tui" "$OUT/ellmgate-netproxy" "$OUT/ellmgate-logdir"
sh "$ROOT/packaging/linux/check-glibc.sh" "$GLIBC_FLOOR" "$OUT/ellmgate-engine" "$OUT/ellmgate-tui" "$OUT/ellmgate-netproxy"
sh "$ROOT/packaging/linux/check-static.sh" "$OUT/ellmgate-logdir"

for machine_service in "$ROOT"/ee/*/packaging/linux/build-machine-service.sh; do
  [ -f "$machine_service" ] || continue
  sh "$machine_service" "$TARGET" "$OUT"
done

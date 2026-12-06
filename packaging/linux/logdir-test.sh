#!/bin/sh
set -eu

usage() {
  printf 'usage: logdir-test.sh [--stage HELPER LOG_FOLDER_SCRIPT] [--probe PROBE]\n' >&2
  exit 2
}

fail() {
  printf 'logdir-test: FAIL: %s\n' "$1" >&2
  exit 1
}

pass() {
  printf 'logdir-test: ok: %s\n' "$1"
}

STAGE_HELPER=
STAGE_SCRIPT=
PROBE=
while [ "$#" -gt 0 ]; do
  case $1 in
    --stage)
      [ "$#" -ge 3 ] || usage
      STAGE_HELPER=$2
      STAGE_SCRIPT=$3
      shift 3
      ;;
    --probe)
      [ "$#" -ge 2 ] || usage
      PROBE=$2
      shift 2
      ;;
    *) usage ;;
  esac
done

[ "$(id -u)" -eq 0 ] || fail "run it as root inside a throwaway container"

if ! command -v setpriv >/dev/null 2>&1 || ! command -v useradd >/dev/null 2>&1; then
  if command -v dnf >/dev/null 2>&1; then
    dnf install -y util-linux shadow-utils >/dev/null
  else
    DEBIAN_FRONTEND=noninteractive apt-get update >/dev/null
    DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends util-linux passwd >/dev/null
  fi
fi
for tool in setpriv useradd getent stat; do
  command -v "$tool" >/dev/null 2>&1 || fail "$tool is not available"
done

ROOT=/var/log/ellmgate
HELPER=/usr/libexec/ellmgate/ellmgate-logdir
FIRST=4301
SECOND=4302
THIRD=4303
NEWCOMER=4304
UNAIDED=4305
SQUATTED=4306
RACER=4307
SWAPPER=4308
MARKER=.ellmgate-machine-logs
MARKER_CONTENT=ellmgate-machine-logs:v1

if [ -n "$STAGE_HELPER" ]; then
  install -d -m 0755 -o root -g root /usr/libexec/ellmgate
  install -m 4755 -o root -g root "$STAGE_HELPER" "$HELPER"
  sh "$STAGE_SCRIPT" "$ROOT" 0 0
fi

mode_of() {
  stat -c '%U:%G %a' "$1"
}

numeric_mode_of() {
  stat -c '%u:%g %a' "$1"
}

add_user() {
  getent passwd "logdir-$1" >/dev/null 2>&1 || useradd -m -u "$1" -U "logdir-$1"
}

as_user() {
  uid=$1
  shift
  setpriv --reuid "$uid" --regid "$uid" --init-groups -- "$@"
}

helper_status() {
  uid=$1
  shift
  set +e
  as_user "$uid" "$HELPER" "$@" 2>/dev/null
  status=$?
  set -e
  printf '%s' "$status"
}

expect_helper() {
  actual=$(helper_status "$2" create)
  [ "$actual" = "$1" ] || fail "the helper exited $actual for uid $2, expected $1 ($3)"
}

expect_own_folder() {
  [ -d "$ROOT/$1" ] && [ ! -L "$ROOT/$1" ] || fail "$ROOT/$1 is not a folder"
  [ "$(numeric_mode_of "$ROOT/$1")" = "$1:$1 700" ] || fail "$ROOT/$1 is $(numeric_mode_of "$ROOT/$1"), expected $1:$1 700"
}

for uid in $FIRST $SECOND $THIRD $NEWCOMER $UNAIDED $SQUATTED $RACER $SWAPPER; do
  add_user "$uid"
done
[ "$(as_user "$FIRST" id -u)" = "$FIRST" ] || fail "setpriv does not run commands as uid $FIRST"

[ "$(mode_of "$ROOT")" = "root:root 755" ] || fail "$ROOT is $(mode_of "$ROOT"), expected root:root 755"
[ "$(mode_of "$HELPER")" = "root:root 4755" ] || fail "$HELPER is $(mode_of "$HELPER"), expected root:root 4755"
[ -f "$ROOT/$MARKER" ] && [ ! -L "$ROOT/$MARKER" ] || fail "$ROOT/$MARKER is not a regular file"
[ "$(mode_of "$ROOT/$MARKER")" = "root:root 644" ] || fail "$ROOT/$MARKER is $(mode_of "$ROOT/$MARKER"), expected root:root 644"
[ "$(cat "$ROOT/$MARKER")" = "$MARKER_CONTENT" ] || fail "$ROOT/$MARKER does not hold $MARKER_CONTENT"
pass "$ROOT is root:root 0755 with its root-owned marker and $HELPER is set-user-ID root"

linkage=$(ldd "$HELPER" 2>&1 || true)
case $linkage in
  *"statically linked"* | *"not a dynamic executable"*) ;;
  *) fail "$HELPER is dynamically linked: $linkage" ;;
esac
if command -v file >/dev/null 2>&1; then
  case $(file -b "$HELPER") in
    *static*) ;;
    *) fail "file does not report $HELPER as statically linked: $(file -b "$HELPER")" ;;
  esac
fi
pass "$HELPER is statically linked"

if as_user "$FIRST" mkdir "$ROOT/$FIRST" 2>/dev/null; then fail "uid $FIRST created a folder in $ROOT without the helper"; fi
if as_user "$FIRST" mkdir "$ROOT/$SECOND" 2>/dev/null; then fail "uid $FIRST created uid $SECOND's folder"; fi
if as_user "$FIRST" touch "$ROOT/filler" 2>/dev/null; then fail "uid $FIRST wrote a file into $ROOT"; fi
for name in "$FIRST" "$SECOND" filler; do
  [ ! -e "$ROOT/$name" ] || fail "$ROOT/$name exists after the refused writes"
done
pass "a user can create nothing in $ROOT by itself"

expect_helper 0 "$FIRST" "first run"
expect_own_folder "$FIRST"
expect_helper 0 "$FIRST" "second run"
expect_own_folder "$FIRST"
as_user "$FIRST" sh -c "printf line > '$ROOT/$FIRST/ellmgate-engine.log'" || fail "uid $FIRST cannot write in its own folder"
if as_user "$SECOND" ls "$ROOT/$FIRST" >/dev/null 2>&1; then fail "uid $SECOND can list uid $FIRST's folder"; fi
pass "the helper creates the caller's own 0700 folder, again without harm, and only its owner can use it"

expect_usage() {
  actual=$(helper_status "$FIRST" "$@")
  [ "$actual" = 2 ] || fail "the helper accepted arguments '$*' (exit $actual)"
}

expect_usage create "$SECOND"
expect_usage "$SECOND"
expect_usage "--uid=$SECOND"
expect_usage
expect_usage create /tmp
[ ! -e "$ROOT/$SECOND" ] || fail "uid $FIRST made the helper create uid $SECOND's folder"
actual=$(set +e; as_user "$FIRST" env LD_PRELOAD=/nonexistent.so HOME=/tmp LC_ALL=xx "$HELPER" create 2>/dev/null; printf '%s' "$?")
[ "$actual" = 0 ] || fail "the helper failed with a hostile environment (exit $actual)"
[ ! -e "$ROOT/$SECOND" ] || fail "an argument or the environment steered the helper to uid $SECOND's folder"
pass "the helper takes no uid, path or environment from its caller"

mkdir -p /tmp/target
ln -s /tmp/target "$ROOT/$SECOND"
expect_helper 6 "$SECOND" "planted symbolic link"
[ "$(numeric_mode_of /tmp/target)" = "0:0 755" ] || fail "the helper changed the target of a planted link"
rm "$ROOT/$SECOND"
mkdir -m 0700 "$ROOT/$SECOND"
chown "$FIRST:$FIRST" "$ROOT/$SECOND"
expect_helper 6 "$SECOND" "folder owned by another uid"
[ "$(numeric_mode_of "$ROOT/$SECOND")" = "$FIRST:$FIRST 700" ] || fail "the helper changed a folder another uid owns"
rmdir "$ROOT/$SECOND"
: >"$ROOT/$SECOND"
expect_helper 6 "$SECOND" "planted file"
rm "$ROOT/$SECOND"
expect_helper 0 "$SECOND" "after the planted entries were removed"
expect_own_folder "$SECOND"
pass "a planted link, file or another uid's folder is refused with exit 6 and left untouched"

mkdir -m 0700 "$ROOT/$THIRD"
expect_helper 0 "$THIRD" "root-owned leftover"
expect_own_folder "$THIRD"
pass "a root-owned folder left by an interrupted run is handed to its uid"

chmod 1733 "$ROOT"
expect_helper 5 "$NEWCOMER" "world-writable root"
chmod 0775 "$ROOT"
expect_helper 5 "$NEWCOMER" "group-writable root"
chmod 0755 "$ROOT"
chown "$FIRST" "$ROOT"
expect_helper 5 "$NEWCOMER" "root not owned by root"
chown root "$ROOT"
mv "$ROOT" "$ROOT.moved"
expect_helper 4 "$NEWCOMER" "missing root"
ln -s "$ROOT.moved" "$ROOT"
expect_helper 5 "$NEWCOMER" "root replaced by a link"
rm "$ROOT"
mv "$ROOT.moved" "$ROOT"
[ ! -e "$ROOT/$NEWCOMER" ] && [ ! -e "$ROOT.moved/$NEWCOMER" ] || fail "the helper created a folder under an unsafe root"
pass "the helper refuses a missing, linked, writable or foreign-owned root"

expect_marker_refused() {
  expect_helper "$1" "$NEWCOMER" "$2"
  [ ! -e "$ROOT/$NEWCOMER" ] || fail "the helper created a folder with $2"
}

mv "$ROOT/$MARKER" /tmp/marker.kept
expect_marker_refused 10 "no marker"
ln -s /tmp/marker.kept "$ROOT/$MARKER"
expect_marker_refused 5 "a marker that is a symbolic link"
rm "$ROOT/$MARKER"
cp /tmp/marker.kept "$ROOT/$MARKER"
chown "$FIRST" "$ROOT/$MARKER"
expect_marker_refused 5 "a marker owned by uid $FIRST"
chown root "$ROOT/$MARKER"
chmod 0664 "$ROOT/$MARKER"
expect_marker_refused 5 "a group-writable marker"
chmod 0644 "$ROOT/$MARKER"
printf 'something else\n' >"$ROOT/$MARKER"
expect_marker_refused 5 "a marker with other content"
rm "$ROOT/$MARKER"
mkdir "$ROOT/$MARKER"
expect_marker_refused 5 "a folder in place of the marker"
rmdir "$ROOT/$MARKER"
mkfifo "$ROOT/$MARKER"
expect_marker_refused 5 "a named pipe in place of the marker"
rm "$ROOT/$MARKER"
mv /tmp/marker.kept "$ROOT/$MARKER"
pass "the helper refuses a root without the installer's root-owned 0644 marker (exit 10) or with any other marker (exit 5)"

PARENT=${ROOT%/*}
parent_state=$(stat -c '%u:%g %a' "$PARENT")
install -d -m 0755 -o root -g root "$PARENT/other-root-folder"
chgrp "$SWAPPER" "$PARENT"
chmod 0775 "$PARENT"
as_user "$SWAPPER" mv "$ROOT" "$PARENT/ellmgate.swapped" || fail "uid $SWAPPER could not rename the root inside its group-writable parent"
as_user "$SWAPPER" mv "$PARENT/other-root-folder" "$ROOT" || fail "uid $SWAPPER could not move another root-owned folder into place"
[ "$(mode_of "$ROOT")" = "root:root 755" ] || fail "the swapped-in folder is $(mode_of "$ROOT")"
expect_helper 10 "$SWAPPER" "a root-owned folder swapped in by a writer of the parent"
[ ! -e "$ROOT/$SWAPPER" ] || fail "the helper created a folder in the swapped-in root"
rmdir "$ROOT"
mv "$PARENT/ellmgate.swapped" "$ROOT"
chown "${parent_state%% *}" "$PARENT"
chmod "${parent_state##* }" "$PARENT"
[ "$(stat -c '%u:%g %a' "$PARENT")" = "$parent_state" ] || fail "$PARENT was not restored"
pass "a root-owned folder swapped in by a writer of a group-writable parent is refused for its missing marker"

as_user "$FIRST" sh -c "printf x > '$ROOT/$MARKER'" 2>/dev/null && fail "uid $FIRST rewrote the marker"
sh "${STAGE_SCRIPT:-/usr/lib/ellmgate/ellmgate-log-folder}" "$ROOT" 0 0
[ "$(mode_of "$ROOT/$MARKER")" = "root:root 644" ] && [ "$(cat "$ROOT/$MARKER")" = "$MARKER_CONTENT" ] || fail "the install sweep did not keep the marker"
pass "users cannot change the marker and the install sweep keeps it"

statuses=/tmp/logdir-race
rm -rf "$statuses"
mkdir "$statuses"
for run in 1 2 3 4 5 6 7 8; do
  (helper_status "$RACER" create >"$statuses/$run") &
done
wait
for run in 1 2 3 4 5 6 7 8; do
  [ "$(cat "$statuses/$run")" = 0 ] || fail "concurrent run $run for uid $RACER exited $(cat "$statuses/$run")"
done
expect_own_folder "$RACER"
pass "eight concurrent runs for one account all succeed and leave its own 0700 folder"

cp "$HELPER" /tmp/unprivileged-logdir
chmod 0755 /tmp/unprivileged-logdir
actual=$(set +e; as_user "$NEWCOMER" /tmp/unprivileged-logdir create 2>/dev/null; printf '%s' "$?")
[ "$actual" = 3 ] || fail "a copy without set-user-ID exited $actual, expected 3"
pass "a copy that is not set-user-ID root refuses with exit 3"

if [ -z "$PROBE" ]; then
  exit 0
fi

probe_field() {
  printf '%s\n' "$1" | sed -n "s/^$2=//p"
}

run_probe() {
  install -m 0755 "$PROBE" /tmp/log-folder-probe
  as_user "$1" /tmp/log-folder-probe
}

report=$(run_probe "$FIRST")
[ "$(probe_field "$report" dir)" = "$ROOT/$FIRST" ] || fail "the client of uid $FIRST chose $(probe_field "$report" dir)"
[ "$(probe_field "$report" fallback)" = none ] || fail "the client of uid $FIRST fell back: $report"

report=$(run_probe "$NEWCOMER")
[ "$(probe_field "$report" dir)" = "$ROOT/$NEWCOMER" ] || fail "the client of uid $NEWCOMER chose $(probe_field "$report" dir): $report"
[ "$(probe_field "$report" fallback)" = none ] || fail "the client of uid $NEWCOMER fell back: $report"
expect_own_folder "$NEWCOMER"
pass "the client creates its missing folder through the helper and logs there"

chmod 0755 "$HELPER"
report=$(run_probe "$UNAIDED")
chmod 4755 "$HELPER"
home=$(getent passwd "logdir-$UNAIDED" | cut -d: -f6)
[ "$(probe_field "$report" dir)" = "$home/.local/share/ellmgate/logs" ] || fail "without the helper the client chose $(probe_field "$report" dir): $report"
[ "$(probe_field "$report" fallback)" = machine_log_folder_unavailable ] || fail "without the helper the client reported $(probe_field "$report" fallback)"
[ ! -e "$ROOT/$UNAIDED" ] || fail "a folder for uid $UNAIDED appeared without the helper"
pass "without a working helper the client logs to its per-user folder and reports machine_log_folder_unavailable"

mkdir -m 0700 "$ROOT/$SQUATTED"
chown "$FIRST:$FIRST" "$ROOT/$SQUATTED"
report=$(run_probe "$SQUATTED")
dir=$(probe_field "$report" dir)
fallback=$(probe_field "$report" fallback)
[ "$dir" != "$ROOT/$SQUATTED" ] || fail "the client of uid $SQUATTED logs into a folder uid $FIRST owns"
case $fallback in
  machine_log_folder_foreign) ;;
  none) [ "$dir" = none ] || fail "the client of uid $SQUATTED chose $dir with no fallback reason" ;;
  *) fail "the client of uid $SQUATTED reported $fallback for a foreign folder" ;;
esac
[ "$(numeric_mode_of "$ROOT/$SQUATTED")" = "$FIRST:$FIRST 700" ] || fail "the client changed the squatted folder"
pass "a squatted folder is never used or changed (log folder $dir, fallback $fallback)"

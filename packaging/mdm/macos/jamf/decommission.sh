#!/bin/sh
set -eu

CLI=${ELLMGATE_CLI:-/Library/Application Support/ellmgate/bin/ellmgate-engine}

trusted_path() {
  [ "$(find "$1" -prune -user "$(id -u)" ! -perm -0020 ! -perm -0002 -print)" = "$1" ]
}

trusted_cli() {
  [ -f "$1" ] && [ -x "$1" ] && [ ! -L "$1" ] && trusted_path "$1" && trusted_path "$(dirname "$1")"
}
DIRECTORY="/Library/Application Support/ellmgate"
LAUNCH_DAEMONS=/Library/LaunchDaemons

[ "$(id -u)" -eq 0 ] || {
  printf 'decommission.sh: must run as root\n' >&2
  exit 1
}

for daemon in "$LAUNCH_DAEMONS"/ai.vindcom.ellmgate.*.plist; do
  [ -f "$daemon" ] || continue
  label=$(basename "$daemon" .plist)
  launchctl bootout "system/$label" 2>/dev/null || true
  rm -f "$daemon"
done

if trusted_cli "$CLI"; then
  "$CLI" unenroll --machine --yes || printf 'decommission.sh: machine unenrolment failed; revoke this device in the admin console\n' >&2
fi

if [ -d "$DIRECTORY" ] && [ ! -L "$DIRECTORY" ]; then
  rm -f "$DIRECTORY/enrollment.json" "$DIRECTORY/enrollment-record.json"
  rmdir "$DIRECTORY" 2>/dev/null || true
fi

exit 0

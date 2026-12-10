ELLMGATE_DAEMON_PREFIX=ai.vindcom.ellmgate.
ELLMGATE_LAUNCH_DAEMONS=/Library/LaunchDaemons

stop_ellmgate_machine_services() {
  for ellmgate_plist in "$ELLMGATE_LAUNCH_DAEMONS"/"$ELLMGATE_DAEMON_PREFIX"*.plist; do
    [ -f "$ellmgate_plist" ] || continue
    ellmgate_label=$(basename "$ellmgate_plist" .plist)
    launchctl bootout "system/$ellmgate_label" 2>/dev/null || true
  done
}

start_ellmgate_machine_services() {
  [ -d "$1" ] && [ ! -L "$1" ] || return 0
  for ellmgate_plist in "$1"/"$ELLMGATE_DAEMON_PREFIX"*.plist; do
    [ -f "$ellmgate_plist" ] && [ ! -L "$ellmgate_plist" ] || continue
    ellmgate_label=$(basename "$ellmgate_plist" .plist)
    ellmgate_daemon="$ELLMGATE_LAUNCH_DAEMONS/$ellmgate_label.plist"
    install -m 0644 -o root -g wheel "$ellmgate_plist" "$ellmgate_daemon"
    launchctl bootout "system/$ellmgate_label" 2>/dev/null || true
    launchctl bootstrap system "$ellmgate_daemon" || printf 'ellmgate: could not start %s\n' "$ellmgate_label" >&2
  done
}

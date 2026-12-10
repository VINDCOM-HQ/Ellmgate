LOGS=/var/log/ellmgate
MARKER="$LOGS/.ellmgate-machine-logs"
MODULE=ellmgate_logdir

@ELLMGATE_MACHINE_SERVICES@

relabel_log_folders() {
  restorecon "$LOGS" "$MARKER" || printf 'ellmgate: restorecon could not label %s and %s\n' "$LOGS" "$MARKER" >&2
  for entry in "$LOGS"/*; do
    case ${entry##*/} in
      '' | *[!0-9]*) continue ;;
    esac
    [ -d "$entry" ] && [ ! -L "$entry" ] || continue
    restorecon "$entry" || printf 'ellmgate: restorecon could not label %s\n' "$entry" >&2
  done
}

if [ "${1:-0}" -eq 0 ] && [ -d /etc/selinux ] && command -v semodule >/dev/null 2>&1; then
  if semodule -l 2>/dev/null | grep -Eq "^$MODULE([[:space:]]|\$)"; then
    semodule -r "$MODULE" || printf 'ellmgate: could not remove the SELinux module %s\n' "$MODULE" >&2
  fi
  if command -v restorecon >/dev/null 2>&1 && [ -d "$LOGS" ]; then
    relabel_log_folders
  fi
fi
if [ "${1:-0}" -eq 0 ]; then
  reload_ellmgate_machine_services
fi

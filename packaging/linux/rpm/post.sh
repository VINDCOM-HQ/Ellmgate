HELPER=/usr/lib/ellmgate/ellmgate-enrollment-policy
CLI=/usr/bin/ellmgate-engine
DIRECTORY=/etc/ellmgate
LOGS=/var/log/ellmgate
LOG_FOLDER=/usr/lib/ellmgate/ellmgate-log-folder
TMPFILES=/usr/lib/tmpfiles.d/ellmgate.conf
LOGDIR_HELPER=/usr/libexec/ellmgate/ellmgate-logdir
SELINUX_MODULE=/usr/share/selinux/packages/ellmgate_logdir.pp
MARKER="$LOGS/.ellmgate-machine-logs"

@ELLMGATE_MACHINE_SERVICES@

relabel_log_folders() {
  restorecon "$LOGS" "$MARKER" "$LOGDIR_HELPER" || printf 'ellmgate: restorecon could not label %s, %s and %s\n' "$LOGS" "$MARKER" "$LOGDIR_HELPER" >&2
  for entry in "$LOGS"/*; do
    case ${entry##*/} in
      '' | *[!0-9]*) continue ;;
    esac
    [ -d "$entry" ] && [ ! -L "$entry" ] || continue
    restorecon "$entry" || printf 'ellmgate: restorecon could not label %s\n' "$entry" >&2
  done
}

if [ -f "$SELINUX_MODULE" ] && [ -d /etc/selinux ] && command -v semodule >/dev/null 2>&1; then
  semodule -i "$SELINUX_MODULE" ||
    printf 'ellmgate: could not load the SELinux module %s; confined users log to their per-user folder\n' "$SELINUX_MODULE" >&2
fi

"$LOG_FOLDER" "$LOGS" 0 0 || exit 1
if command -v systemd-tmpfiles >/dev/null 2>&1; then
  systemd-tmpfiles --create "$TMPFILES" || printf 'ellmgate: systemd-tmpfiles could not apply %s\n' "$TMPFILES" >&2
fi
if command -v restorecon >/dev/null 2>&1; then
  relabel_log_folders
fi

if [ -n "${ELLMGATE_CONSOLE_URL:-}" ]; then
  "$HELPER" install "$DIRECTORY" root
else
  "$HELPER" prepare "$DIRECTORY" root
fi
if [ -n "${ELLMGATE_TOKEN_FILE:-}" ]; then
  "$HELPER" redeem "$CLI" "$ELLMGATE_TOKEN_FILE"
fi
start_ellmgate_machine_services

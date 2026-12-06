DIRECTORY=/etc/ellmgate
MODULE=ellmgate_logdir

if [ "${1:-0}" -eq 0 ]; then
  rm -f "$DIRECTORY/enrollment.json" "$DIRECTORY/enrollment-record.json"
  rmdir "$DIRECTORY" 2>/dev/null || true
  if [ -d /etc/selinux ] && command -v semodule >/dev/null 2>&1 && semodule -l 2>/dev/null | grep -Eq "^$MODULE([[:space:]]|\$)"; then
    semodule -r "$MODULE" || printf 'ellmgate: could not remove the SELinux module %s\n' "$MODULE" >&2
  fi
fi

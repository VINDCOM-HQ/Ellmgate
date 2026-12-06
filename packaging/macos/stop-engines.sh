ELLMGATE_STOP_SECONDS=10

ellmgate_engine_pids() {
  ps -axo pid=,comm= | while read -r ellmgate_pid ellmgate_command; do
    if [ "$ellmgate_command" = "$1" ]; then
      printf '%s\n' "$ellmgate_pid"
    fi
  done
}

ellmgate_signal() {
  for ellmgate_pid in $2; do
    kill "-$1" "$ellmgate_pid" 2>/dev/null || true
  done
}

stop_ellmgate_engines() {
  ellmgate_pids=$(ellmgate_engine_pids "$1")
  [ -n "$ellmgate_pids" ] || return 0
  printf 'ellmgate: stopping running engines: %s\n' "$(printf '%s' "$ellmgate_pids" | tr '\n' ' ')" >&2
  ellmgate_signal TERM "$ellmgate_pids"
  ellmgate_waited=0
  while [ "$ellmgate_waited" -lt "$ELLMGATE_STOP_SECONDS" ]; do
    sleep 1
    ellmgate_waited=$((ellmgate_waited + 1))
    ellmgate_pids=$(ellmgate_engine_pids "$1")
    [ -n "$ellmgate_pids" ] || return 0
  done
  ellmgate_signal KILL "$ellmgate_pids"
}

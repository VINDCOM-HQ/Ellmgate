ELLMGATE_ENGINE=/usr/bin/ellmgate-engine
ELLMGATE_STOP_SECONDS=10

ellmgate_engine_pids() {
  for ellmgate_proc in /proc/[0-9]*; do
    ellmgate_exe=$(readlink "$ellmgate_proc/exe" 2>/dev/null) || continue
    case $ellmgate_exe in
      "$ELLMGATE_ENGINE" | "$ELLMGATE_ENGINE (deleted)") printf '%s\n' "${ellmgate_proc#/proc/}" ;;
    esac
  done
}

ellmgate_signal() {
  for ellmgate_pid in $2; do
    kill "-$1" "$ellmgate_pid" 2>/dev/null || true
  done
}

stop_ellmgate_engines() {
  ellmgate_pids=$(ellmgate_engine_pids)
  [ -n "$ellmgate_pids" ] || return 0
  printf 'ellmgate: stopping running engines: %s\n' "$(printf '%s' "$ellmgate_pids" | tr '\n' ' ')" >&2
  ellmgate_signal TERM "$ellmgate_pids"
  ellmgate_waited=0
  while [ "$ellmgate_waited" -lt "$ELLMGATE_STOP_SECONDS" ]; do
    sleep 1
    ellmgate_waited=$((ellmgate_waited + 1))
    ellmgate_pids=$(ellmgate_engine_pids)
    [ -n "$ellmgate_pids" ] || return 0
  done
  ellmgate_signal KILL "$ellmgate_pids"
}

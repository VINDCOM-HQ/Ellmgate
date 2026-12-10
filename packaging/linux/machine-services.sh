ELLMGATE_MACHINE_UNITS='@ELLMGATE_MACHINE_UNITS@'

ellmgate_machine_units() {
  for ellmgate_unit in $ELLMGATE_MACHINE_UNITS; do
    case $ellmgate_unit in
      ellmgate-*.service) printf '%s\n' "$ellmgate_unit" ;;
    esac
  done
}

ellmgate_systemctl_present() {
  command -v systemctl >/dev/null 2>&1
}

ellmgate_systemd_running() {
  ellmgate_systemctl_present && [ -d /run/systemd/system ]
}

reload_ellmgate_machine_services() {
  ellmgate_systemd_running || return 0
  systemctl daemon-reload || printf 'ellmgate: systemctl daemon-reload failed\n' >&2
}

start_ellmgate_machine_services() {
  ellmgate_systemctl_present || return 0
  reload_ellmgate_machine_services
  for ellmgate_name in $(ellmgate_machine_units); do
    systemctl enable "$ellmgate_name" >/dev/null 2>&1 || printf 'ellmgate: could not enable %s\n' "$ellmgate_name" >&2
    if ellmgate_systemd_running; then
      systemctl restart "$ellmgate_name" || printf 'ellmgate: could not start %s\n' "$ellmgate_name" >&2
    fi
  done
}

stop_ellmgate_machine_services() {
  ellmgate_systemd_running || return 0
  for ellmgate_name in $(ellmgate_machine_units); do
    systemctl stop "$ellmgate_name" || printf 'ellmgate: could not stop %s\n' "$ellmgate_name" >&2
  done
}

disable_ellmgate_machine_services() {
  ellmgate_systemctl_present || return 0
  stop_ellmgate_machine_services
  for ellmgate_name in $(ellmgate_machine_units); do
    systemctl disable "$ellmgate_name" >/dev/null 2>&1 || printf 'ellmgate: could not disable %s\n' "$ellmgate_name" >&2
  done
}

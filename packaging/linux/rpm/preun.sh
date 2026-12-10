CLI=/usr/bin/ellmgate-engine

@ELLMGATE_STOP_ENGINES@

@ELLMGATE_MACHINE_SERVICES@

if [ "${1:-0}" -eq 0 ]; then
  disable_ellmgate_machine_services
  stop_ellmgate_engines
  if [ -x "$CLI" ]; then
    "$CLI" unenroll --machine --yes || printf 'ellmgate: machine unenrolment failed; revoke this device in the admin console\n' >&2
  fi
fi

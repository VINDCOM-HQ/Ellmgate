CLI=/usr/bin/ellmgate-engine

@ELLMGATE_STOP_ENGINES@

if [ "${1:-0}" -eq 0 ]; then
  stop_ellmgate_engines
  if [ -x "$CLI" ]; then
    "$CLI" unenroll --machine --yes || printf 'ellmgate: machine unenrolment failed; revoke this device in the admin console\n' >&2
  fi
fi

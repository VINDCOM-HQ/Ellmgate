#!/bin/sh
set -u

CLI=${ELLMGATE_CLI:-/Library/Application Support/ellmgate/bin/ellmgate-engine}

trusted_path() {
  [ "$(find "$1" -prune -user "$(id -u)" ! -perm -0020 ! -perm -0002 -print)" = "$1" ]
}

trusted_cli() {
  [ -f "$1" ] && [ -x "$1" ] && [ ! -L "$1" ] && trusted_path "$1" && trusted_path "$(dirname "$1")"
}

[ "$(id -u)" -eq 0 ] || {
  printf 'user-keys.sh: must run as root\n' >&2
  exit 77
}

if ! trusted_cli "$CLI"; then
  printf 'user-keys.sh: the Ellmgate engine %s is missing, or it or its directory is not owned by root or is writable by other users\n' "$CLI" >&2
  exit 1
fi

status=0
"$CLI" enrollment user-keys --machine || status=$?

case $status in
  0) printf 'user-keys.sh: the machine user-keys document is in place\n' ;;
  12) printf 'user-keys.sh: this Mac is not enrolled; deploy the enrolment pkg with an activation token first\n' >&2 ;;
  77) printf 'user-keys.sh: the engine did not run as root\n' >&2 ;;
  *) printf 'user-keys.sh: writing the machine user-keys document failed with exit code %s\n' "$status" >&2 ;;
esac

exit "$status"

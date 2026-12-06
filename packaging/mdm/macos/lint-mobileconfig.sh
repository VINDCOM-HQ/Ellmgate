#!/bin/sh
set -eu

usage() {
  printf 'usage: lint-mobileconfig.sh PROFILE.mobileconfig\n' >&2
  exit 2
}

[ "$#" -eq 1 ] || usage

PROFILE=$1

/usr/bin/plutil -lint "$PROFILE" >/dev/null
if /usr/bin/grep -Eqi 'egt_' "$PROFILE"; then
  printf 'lint-mobileconfig.sh: the profile contains what looks like an enrolment token; tokens never belong in a profile\n' >&2
  exit 1
fi
printf 'lint-mobileconfig.sh: %s is a valid property list with no token marker\n' "$PROFILE"

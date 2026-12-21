#!/bin/sh
set -u

CLI=${ELLMGATE_CLI:-/Library/Application Support/ellmgate/bin/ellmgate-engine}

trusted_path() {
  [ "$(find "$1" -prune -user "$(id -u)" ! -perm -0020 ! -perm -0002 -print)" = "$1" ]
}

trusted_cli() {
  [ -f "$1" ] && [ -x "$1" ] && [ ! -L "$1" ] && trusted_path "$1" && trusted_path "$(dirname "$1")"
}

if ! trusted_cli "$CLI"; then
  printf '<result>not-installed-or-untrusted</result>\n'
  exit 0
fi

status_json=$("$CLI" enrollment status --machine --json 2>/dev/null) || status_json=""
state=$(printf '%s' "$status_json" | /usr/bin/plutil -extract state raw -o - - 2>/dev/null) || state=""
device_key=$(printf '%s' "$status_json" | /usr/bin/plutil -extract machine.deviceKey raw -o - - 2>/dev/null) || device_key=""
user_keys=$(printf '%s' "$status_json" | /usr/bin/plutil -extract machine.userKeys raw -o - - 2>/dev/null) || user_keys=""

case $state in
  unenrolled | enrolled | mismatch | revoked | pending) ;;
  *)
    printf '<result>unknown</result>\n'
    exit 0
    ;;
esac

case $device_key in
  present | absent | unavailable) ;;
  *) device_key=unknown ;;
esac

case $user_keys in
  present | absent) ;;
  *) user_keys=unknown ;;
esac

printf '<result>%s device-key=%s user-keys=%s</result>\n' "$state" "$device_key" "$user_keys"

exit 0

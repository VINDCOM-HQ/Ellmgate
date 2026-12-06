#!/bin/sh
set -eu
umask 077
export LC_ALL=C

POLICY_FILE_NAME="enrollment.json"
RECORD_FILE_NAME="enrollment-record.json"
MAX_URL_LENGTH=2048
MAX_PINNED_KEYS=4
URL_PATTERN='^https://([A-Za-z0-9]([A-Za-z0-9-]{0,61}[A-Za-z0-9])?(\.[A-Za-z0-9]([A-Za-z0-9-]{0,61}[A-Za-z0-9])?)*|\[[0-9A-Fa-f:.]+\])(:[0-9]{1,5})?(/[A-Za-z0-9._~%/-]*)?$'
UUID_PATTERN='^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$'
PINNED_KEY_PATTERN='^k1_[A-Za-z0-9_-]{16}:[A-Za-z0-9_-]{43}$'
PROXY_URL_PATTERN='^https?://([A-Za-z0-9]([A-Za-z0-9-]{0,61}[A-Za-z0-9])?(\.[A-Za-z0-9]([A-Za-z0-9-]{0,61}[A-Za-z0-9])?)*|\[[0-9A-Fa-f:.]+\])(:[0-9]{1,5})?/?$'
BYPASS_ENTRY_PATTERN='^[A-Za-z0-9.*_:/<>-]+$|^\[[0-9A-Fa-f:.]+\]$'
PEM_JSON='"-----BEGIN CERTIFICATE-----(\\n[A-Za-z0-9+/=]+)+\\n-----END CERTIFICATE-----(\\n)?"'
MAX_BYPASS_ENTRIES=100
MAX_CA_JSON_LENGTH=200000
NEWLINE='
'
CARRIAGE_RETURN=$(printf '\r')

fail() {
  printf 'ellmgate-enrollment-policy: %s\n' "$1" >&2
  exit 1
}

usage() {
  printf '%s\n' \
    "usage: ellmgate-enrollment-policy.sh render [--from-file FILE]" \
    "       ellmgate-enrollment-policy.sh install DIRECTORY GROUP [--from-file FILE]" \
    "       ellmgate-enrollment-policy.sh prepare DIRECTORY GROUP" \
    "       ellmgate-enrollment-policy.sh remove DIRECTORY" \
    "       ellmgate-enrollment-policy.sh redeem CLI TOKEN_FILE" \
    "       ellmgate-enrollment-policy.sh user-keys CLI" \
    "       ellmgate-enrollment-policy.sh check CLI enrolled|user-keys" >&2
  exit 2
}

is_single_line() {
  case $1 in
    *"$NEWLINE"* | *"$CARRIAGE_RETURN"*) return 1 ;;
  esac
  return 0
}

matches() {
  is_single_line "$2" || return 1
  printf '%s' "$2" | grep -Eq -- "$1"
}

contains_token_marker() {
  printf '%s' "$1" | grep -Eqi -- 'egt_'
}

load_file() {
  file=$1
  if [ ! -f "$file" ] || [ -L "$file" ]; then
    fail "seed file $file is not a regular file"
  fi
  while IFS= read -r line || [ -n "$line" ]; do
    case $line in
      '' | '#'*) ;;
      ELLMGATE_CONSOLE_URL=*) ELLMGATE_CONSOLE_URL=${line#*=} ;;
      ELLMGATE_DEPLOYMENT_ID=*) ELLMGATE_DEPLOYMENT_ID=${line#*=} ;;
      ELLMGATE_PINNED_KEYS=*) ELLMGATE_PINNED_KEYS=${line#*=} ;;
      ELLMGATE_ALLOW_USER_ENROLLMENT=*) ELLMGATE_ALLOW_USER_ENROLLMENT=${line#*=} ;;
      ELLMGATE_ALLOW_USER_UNENROLL=*) ELLMGATE_ALLOW_USER_UNENROLL=${line#*=} ;;
      ELLMGATE_PROXY_URL=*) ELLMGATE_PROXY_URL=${line#*=} ;;
      ELLMGATE_PROXY_BYPASS=*) ELLMGATE_PROXY_BYPASS=${line#*=} ;;
      ELLMGATE_TRUSTED_CA_CERTIFICATES=*) ELLMGATE_TRUSTED_CA_CERTIFICATES=${line#*=} ;;
      *) fail "seed file $file has an unsupported line" ;;
    esac
  done <"$file"
}

flag_json() {
  case $2 in
    true | 1 | yes) printf 'true' ;;
    false | 0 | no) printf 'false' ;;
    *) fail "$1 must be true or false" ;;
  esac
}

console_url_json() {
  url=$1
  [ -n "$url" ] || fail "ELLMGATE_CONSOLE_URL is required"
  [ "${#url}" -le "$MAX_URL_LENGTH" ] || fail "ELLMGATE_CONSOLE_URL is too long"
  contains_token_marker "$url" && fail "policy values must never contain an enrolment token"
  matches "$URL_PATTERN" "$url" || fail "ELLMGATE_CONSOLE_URL must be an https:// URL with an ASCII (punycode) host and no credentials, query or fragment"
  printf '"%s"' "$url"
}

deployment_id_json() {
  matches "$UUID_PATTERN" "$1" || fail "ELLMGATE_DEPLOYMENT_ID must be a lowercase UUID"
  printf '"%s"' "$1"
}

pinned_keys_json() {
  keys=$1
  contains_token_marker "$keys" && fail "policy values must never contain an enrolment token"
  is_single_line "$keys" || fail "ELLMGATE_PINNED_KEYS must be a single line"
  count=0
  seen=","
  output="["
  remaining="$keys,"
  while [ -n "$remaining" ]; do
    entry=${remaining%%,*}
    remaining=${remaining#*,}
    matches "$PINNED_KEY_PATTERN" "$entry" || fail "ELLMGATE_PINNED_KEYS entries must be kid:publicKey"
    kid=${entry%%:*}
    public_key=${entry#*:}
    case $seen in
      *",$kid,"*) fail "ELLMGATE_PINNED_KEYS key ids must be unique" ;;
    esac
    seen="$seen$kid,"
    count=$((count + 1))
    [ "$count" -le "$MAX_PINNED_KEYS" ] || fail "ELLMGATE_PINNED_KEYS allows at most $MAX_PINNED_KEYS keys"
    [ "$count" -eq 1 ] || output="$output,"
    output="$output{\"kid\":\"$kid\",\"publicKey\":\"$public_key\"}"
  done
  printf '%s]' "$output"
}

proxy_url_json() {
  url=$1
  [ "${#url}" -le "$MAX_URL_LENGTH" ] || fail "ELLMGATE_PROXY_URL is too long"
  contains_token_marker "$url" && fail "policy values must never contain an enrolment token"
  matches "$PROXY_URL_PATTERN" "$url" || fail "ELLMGATE_PROXY_URL must be an http:// or https:// URL with a host and optional port, and no credentials, path, query or fragment"
  printf '"%s"' "$url"
}

proxy_bypass_json() {
  entries=$1
  contains_token_marker "$entries" && fail "policy values must never contain an enrolment token"
  is_single_line "$entries" || fail "ELLMGATE_PROXY_BYPASS must be a single line"
  count=0
  output="["
  remaining="$entries,"
  while [ -n "$remaining" ]; do
    entry=${remaining%%,*}
    remaining=${remaining#*,}
    [ -n "$entry" ] || continue
    matches "$BYPASS_ENTRY_PATTERN" "$entry" || fail "ELLMGATE_PROXY_BYPASS entries must be host names, addresses, ranges or <local>"
    count=$((count + 1))
    [ "$count" -le "$MAX_BYPASS_ENTRIES" ] || fail "ELLMGATE_PROXY_BYPASS allows at most $MAX_BYPASS_ENTRIES entries"
    [ "$count" -eq 1 ] || output="$output,"
    output="$output\"$entry\""
  done
  printf '%s]' "$output"
}

trusted_ca_json() {
  value=$1
  [ "${#value}" -le "$MAX_CA_JSON_LENGTH" ] || fail "ELLMGATE_TRUSTED_CA_CERTIFICATES is too long"
  matches "^\[$PEM_JSON(,$PEM_JSON)*\]$" "$value" || fail "ELLMGATE_TRUSTED_CA_CERTIFICATES must be a single-line JSON list of PEM certificates with line breaks written as \n"
  printf '%s' "$value"
}

render_document() {
  url_json=$(console_url_json "${ELLMGATE_CONSOLE_URL:-}") || exit 1
  document="{\"consoleUrl\":$url_json"
  if [ -n "${ELLMGATE_DEPLOYMENT_ID:-}" ]; then
    deployment_json=$(deployment_id_json "$ELLMGATE_DEPLOYMENT_ID") || exit 1
    document="$document,\"expectedDeploymentId\":$deployment_json"
  fi
  if [ -n "${ELLMGATE_PINNED_KEYS:-}" ]; then
    keys_json=$(pinned_keys_json "$ELLMGATE_PINNED_KEYS") || exit 1
    document="$document,\"pinnedKeys\":$keys_json"
  fi
  if [ -n "${ELLMGATE_ALLOW_USER_ENROLLMENT:-}" ]; then
    enrollment_json=$(flag_json ELLMGATE_ALLOW_USER_ENROLLMENT "$ELLMGATE_ALLOW_USER_ENROLLMENT") || exit 1
    document="$document,\"allowUserEnrollment\":$enrollment_json"
  fi
  if [ -n "${ELLMGATE_ALLOW_USER_UNENROLL:-}" ]; then
    unenroll_json=$(flag_json ELLMGATE_ALLOW_USER_UNENROLL "$ELLMGATE_ALLOW_USER_UNENROLL") || exit 1
    document="$document,\"allowUserUnenroll\":$unenroll_json"
  fi
  if [ -n "${ELLMGATE_PROXY_URL:-}" ]; then
    proxy_json=$(proxy_url_json "$ELLMGATE_PROXY_URL") || exit 1
    document="$document,\"proxyUrl\":$proxy_json"
  fi
  if [ -n "${ELLMGATE_PROXY_BYPASS:-}" ]; then
    bypass_json=$(proxy_bypass_json "$ELLMGATE_PROXY_BYPASS") || exit 1
    document="$document,\"proxyBypass\":$bypass_json"
  fi
  if [ -n "${ELLMGATE_TRUSTED_CA_CERTIFICATES:-}" ]; then
    ca_json=$(trusted_ca_json "$ELLMGATE_TRUSTED_CA_CERTIFICATES") || exit 1
    document="$document,\"trustedCaCertificates\":$ca_json"
  fi
  printf '%s}\n' "$document"
}

require_root() {
  [ "$(id -u)" -eq 0 ] || fail "must run as root"
}

writable_by_others() {
  [ -n "$(find "$1" -prune \( -perm -0020 -o -perm -0002 \) -print)" ]
}

ensure_directory() {
  directory=$1
  group=$2
  if [ -L "$directory" ]; then
    fail "$directory is a symbolic link"
  fi
  if [ -e "$directory" ]; then
    [ -d "$directory" ] || fail "$directory is not a directory"
    [ -O "$directory" ] || fail "$directory is not owned by root; remove it and reinstall"
    if writable_by_others "$directory"; then
      fail "$directory is writable by a group or other users; remove it and reinstall"
    fi
  else
    mkdir -m 0755 "$directory"
  fi
  chown "root:$group" "$directory"
  chmod 0755 "$directory"
}

normalise_record() {
  record="$1/$RECORD_FILE_NAME"
  if [ -L "$record" ]; then
    fail "$record is a symbolic link"
  fi
  if [ -f "$record" ]; then
    [ -O "$record" ] || fail "$record is not owned by root"
    chown "root:$2" "$record"
    chmod 0644 "$record"
  fi
}

write_policy() {
  directory=$1
  group=$2
  document=$3
  target="$directory/$POLICY_FILE_NAME"
  if [ -L "$target" ] || { [ -e "$target" ] && [ ! -f "$target" ]; }; then
    fail "$target exists and is not a regular file"
  fi
  temporary=$(mktemp "$directory/.$POLICY_FILE_NAME.XXXXXX")
  trap 'rm -f "$temporary"' EXIT HUP INT TERM
  printf '%s\n' "$document" >"$temporary"
  chown "root:$group" "$temporary"
  chmod 0644 "$temporary"
  sync
  mv -f "$temporary" "$target"
  trap - EXIT HUP INT TERM
  sync
}

remove_policy() {
  target="$1/$POLICY_FILE_NAME"
  if [ -L "$target" ] || [ -f "$target" ]; then
    rm -f "$target"
  fi
}

accessible_by_others() {
  [ -n "$(find "$1" -prune \( -perm -0004 -o -perm -0040 -o -perm -0002 -o -perm -0020 \) -print)" ]
}

redeem_token() {
  cli=$1
  token_file=$2
  if [ ! -f "$cli" ] || [ ! -x "$cli" ] || [ -L "$cli" ]; then
    rm -f "$token_file"
    fail "the Ellmgate CLI $cli is not an executable regular file; the token file has been deleted"
  fi
  cli_directory=$(dirname "$cli")
  if [ ! -O "$cli" ] || [ ! -O "$cli_directory" ] || writable_by_others "$cli" || writable_by_others "$cli_directory"; then
    rm -f "$token_file"
    fail "the Ellmgate CLI $cli and its directory must be owned by root and not writable by other users; the token file has been deleted"
  fi
  if [ -L "$token_file" ] || [ ! -f "$token_file" ]; then
    rm -f "$token_file"
    fail "token file $token_file is not a regular file"
  fi
  if [ ! -O "$token_file" ] || accessible_by_others "$token_file"; then
    rm -f "$token_file"
    fail "token file $token_file must be owned by root with mode 0400 or 0600; it has been deleted"
  fi
  status=0
  "$cli" enroll --machine --token-file "$token_file" || status=$?
  rm -f "$token_file"
  [ "$status" -eq 0 ] || fail "machine enrolment failed with exit code $status"
}

require_trusted_cli() {
  cli=$1
  if [ ! -f "$cli" ] || [ ! -x "$cli" ] || [ -L "$cli" ]; then
    fail "the Ellmgate CLI $cli is not an executable regular file"
  fi
  cli_directory=$(dirname "$cli")
  if [ ! -O "$cli" ] || [ ! -O "$cli_directory" ] || writable_by_others "$cli" || writable_by_others "$cli_directory"; then
    fail "the Ellmgate CLI $cli and its directory must be owned by root and not writable by other users"
  fi
}

write_user_keys() {
  cli=$1
  require_trusted_cli "$cli"
  status=0
  "$cli" enrollment user-keys --machine || status=$?
  [ "$status" -eq 0 ] || fail "writing the machine user-keys document failed with exit code $status"
}

check_machine_status() {
  cli=$1
  condition=$2
  require_trusted_cli "$cli"
  status_json=$("$cli" enrollment status --machine --json) || exit 1
  case $status_json in
    '{"state":"enrolled",'*) ;;
    *) exit 1 ;;
  esac
  [ "$condition" = enrolled ] && exit 0
  case $status_json in
    *'"userKeys":"present"'*) exit 0 ;;
  esac
  exit 1
}

parse_seed_option() {
  if [ "$#" -eq 0 ]; then
    return 0
  fi
  if [ "$#" -ne 2 ] || [ "$1" != "--from-file" ]; then
    usage
  fi
  load_file "$2"
}

main() {
  [ "$#" -ge 1 ] || usage
  command=$1
  shift
  case $command in
    render)
      parse_seed_option "$@"
      render_document
      ;;
    install)
      [ "$#" -ge 2 ] || usage
      directory=$1
      group=$2
      shift 2
      parse_seed_option "$@"
      require_root
      document=$(render_document) || exit 1
      ensure_directory "$directory" "$group"
      normalise_record "$directory" "$group"
      write_policy "$directory" "$group" "$document"
      ;;
    prepare)
      [ "$#" -eq 2 ] || usage
      require_root
      ensure_directory "$1" "$2"
      normalise_record "$1" "$2"
      ;;
    remove)
      [ "$#" -eq 1 ] || usage
      require_root
      remove_policy "$1"
      ;;
    redeem)
      [ "$#" -eq 2 ] || usage
      require_root
      redeem_token "$1" "$2"
      ;;
    user-keys)
      [ "$#" -eq 1 ] || usage
      require_root
      write_user_keys "$1"
      ;;
    check)
      [ "$#" -eq 2 ] || usage
      case $2 in
        enrolled | user-keys) ;;
        *) usage ;;
      esac
      require_root
      check_machine_status "$1" "$2"
      ;;
    *) usage ;;
  esac
}

main "$@"

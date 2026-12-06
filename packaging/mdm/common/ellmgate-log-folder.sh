#!/bin/sh
set -eu

MARKER=.ellmgate-machine-logs
MARKER_CONTENT=ellmgate-machine-logs:v1

usage() {
  printf 'usage: ellmgate-log-folder FOLDER OWNER_UID GROUP_ID\n' >&2
  exit 2
}

refuse() {
  printf 'ellmgate: %s\n' "$1" >&2
  exit 1
}

numeric_owner() {
  ls -ldn -- "$1" | awk '{ print $3 }'
}

is_number() {
  case $1 in
    '' | *[!0-9]*) return 1 ;;
    *) return 0 ;;
  esac
}

[ "$#" -eq 3 ] || usage
FOLDER=$1
OWNER=$2
GROUP=$3
is_number "$OWNER" || usage
is_number "$GROUP" || usage
case $FOLDER in
  /*/*) ;;
  *) usage ;;
esac
NAME=${FOLDER##*/}
case $NAME in
  '' | . | ..) usage ;;
esac

PARENT=$(cd -P "${FOLDER%/*}" && pwd -P) || refuse "the parent folder of $FOLDER does not exist"
EXPECTED=${PARENT%/}/$NAME

if [ -L "$FOLDER" ]; then
  unlink "$FOLDER"
fi
if [ ! -e "$FOLDER" ] && [ ! -L "$FOLDER" ]; then
  mkdir -m 0700 "$FOLDER" 2>/dev/null || true
fi

cd -P "$FOLDER" 2>/dev/null || refuse "$FOLDER is not a directory; remove it and install again"
[ "$(pwd -P)" = "$EXPECTED" ] || refuse "$FOLDER does not resolve to itself; remove it and install again"
[ "$(numeric_owner .)" = "$OWNER" ] || refuse "$FOLDER is not owned by uid $OWNER; remove it and install again"
chown "$OWNER:$GROUP" .
chmod 0755 .

remove_entry() {
  if rm -rf -- "$1"; then
    printf 'ellmgate: removed %s/%s, %s\n' "$FOLDER" "$1" "$2" >&2
  else
    printf 'ellmgate: could not remove %s/%s, %s\n' "$FOLDER" "$1" "$2" >&2
  fi
}

for entry in * .[!.]* ..?*; do
  [ -e "$entry" ] || [ -L "$entry" ] || continue
  holder=$(numeric_owner "$entry")
  if is_number "$entry"; then
    [ "$holder" = "$entry" ] && continue
    remove_entry "$entry" "which uid $holder held in place of uid $entry"
  else
    [ "$holder" = "$OWNER" ] && continue
    remove_entry "$entry" "which uid $holder created and no account uses"
  fi
done

rm -rf -- "$MARKER"
(umask 077 && printf '%s\n' "$MARKER_CONTENT" >"$MARKER")
chown "$OWNER:$GROUP" "$MARKER"
chmod 0644 "$MARKER"

exit 0

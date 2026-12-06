#!/bin/sh
set -eu
umask 077

IFS= read -r token
IFS= read -r password

install -d -m 0755 /etc/ellmgate
install -m 0644 "$LANE_RUN/enrollment.json" /etc/ellmgate/enrollment.json
install -d -m 0700 /run/ellmgate-machine
printf '%s\n' "$token" > /run/ellmgate-machine/token
unset token
install -m 0755 "$LANE_BIN/ellmgate-engine" /usr/local/bin/ellmgate-engine

if [ "$LANE_BRIDGE" = forward ]; then
  socat "TCP-LISTEN:$CONSOLE_PORT,bind=127.0.0.1,fork,reuseaddr" "TCP:host.docker.internal:$CONSOLE_PORT" &
  socat "TCP-LISTEN:$GATEWAY_PORT,bind=127.0.0.1,fork,reuseaddr" "TCP:host.docker.internal:$GATEWAY_PORT" &
  engine_port=$((ENGINE_PORT + 1))
  socat "TCP-LISTEN:$ENGINE_PORT,bind=0.0.0.0,fork,reuseaddr" "TCP:127.0.0.1:$engine_port" &
else
  engine_port=$ENGINE_PORT
fi

root_home=/root
root_xdg_state=/run/ellmgate-machine/state
root_state="$root_home/.local/share/ellmgate/state"
install -d -m 0700 "$root_xdg_state" "$root_home/.local" "$root_home/.local/share" "$root_home/.local/share/ellmgate" \
  "$root_state"
printf '%s' "$CLOCK_OFFSET_MS" > "$root_state/test-clock-offset-ms"

enrolled=$(umask 022 && env -i PATH=/usr/local/bin:/usr/bin:/bin HOME="$root_home" \
  ELLMGATE_TEST_HOME="$root_home" \
  XDG_STATE_HOME="$root_xdg_state" \
  ELLMGATE_REQUIRE_TEST_CLOCK=1 \
  ELLMGATE_TEST_CLOCK_OFFSET_FILE="$root_state/test-clock-offset-ms" \
  /usr/local/bin/ellmgate-engine enroll --machine --json --token-file /run/ellmgate-machine/token) || {
  code=$?
  rm -f /run/ellmgate-machine/token
  printf 'lane-enrol-refused %s\n' "$code"
  exit "$code"
}
rm -f /run/ellmgate-machine/token
printf 'lane-enrolled %s\n' "$enrolled"

home=/home/ellmgate
user_state="$home/.local/share/ellmgate/state"
install -d -o 1001 -g 1001 -m 0700 "$home" "$home/data" "$home/config" "$home/cache" "$home/state" \
  "$home/.local" "$home/.local/share" "$home/.local/share/ellmgate" "$user_state" \
  "$home/keys" "$home/managed" "$home/logs" "$home/workspace"
printf '%s' "$CLOCK_OFFSET_MS" > "$user_state/test-clock-offset-ms"
chown 1001:1001 "$user_state/test-clock-offset-ms"

printf 'lane-serving\n'
cd "$home/workspace"
exec env -i \
  PATH=/usr/local/bin:/usr/bin:/bin \
  HOME="$home" \
  ELLMGATE_TEST_HOME="$home" \
  XDG_DATA_HOME="$home/data" \
  XDG_CONFIG_HOME="$home/config" \
  XDG_CACHE_HOME="$home/cache" \
  XDG_STATE_HOME="$home/state" \
  ELLMGATE_INSECURE_TEST_STORAGE_KEY_DIR="$home/keys" \
  ELLMGATE_REQUIRE_INSECURE_TEST_STORAGE=1 \
  ELLMGATE_REQUIRE_TEST_CLOCK=1 \
  ELLMGATE_MANAGED_CONFIG_DIR="$home/managed" \
  ELLMGATE_LOG_DIR="$home/logs" \
  ELLMGATE_TEST_CLOCK_OFFSET_FILE="$user_state/test-clock-offset-ms" \
  ELLMGATE_SERVER_PASSWORD="$password" \
  setpriv --reuid=1001 --regid=1001 --clear-groups \
  /usr/local/bin/ellmgate-engine serve --hostname 127.0.0.1 --port "$engine_port"

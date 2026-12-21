#!/bin/sh
set -eu

usage() {
  printf 'usage: smoke-test.sh [--desktop] OLD_DIR OLD_VERSION NEW_DIR NEW_VERSION\n       smoke-test.sh --from-legacy SINGLE_PACKAGE NEW_DIR NEW_VERSION\n       smoke-test.sh --from-previous PREVIOUS_DIR NEW_DIR NEW_VERSION\n       smoke-test.sh --apparmor-host NEW_DIR NEW_VERSION\n' >&2
  exit 2
}

fail() {
  printf 'smoke-test: FAIL: %s\n' "$1" >&2
  exit 1
}

pass() {
  printf 'smoke-test: ok: %s\n' "$1"
}

DESKTOP=no
LEGACY_PACKAGE=
PREVIOUS_DIR=
APPARMOR_HOST=no
while [ "$#" -gt 0 ]; do
  case $1 in
    --desktop)
      DESKTOP=yes
      shift
      ;;
    --from-legacy)
      [ "$#" -eq 4 ] || usage
      LEGACY_PACKAGE=$2
      shift 2
      set -- "$(dirname "$LEGACY_PACKAGE")" legacy "$@"
      break
      ;;
    --from-previous)
      [ "$#" -eq 4 ] || usage
      PREVIOUS_DIR=$2
      shift 2
      set -- "$PREVIOUS_DIR" previous "$@"
      break
      ;;
    --apparmor-host)
      [ "$#" -eq 3 ] || usage
      APPARMOR_HOST=yes
      shift
      set -- "$1" "$2" "$@"
      break
      ;;
    *) break ;;
  esac
done
[ "$#" -eq 4 ] || usage
OLD_DIR=$1
OLD_VERSION=$2
NEW_DIR=$3
NEW_VERSION=$4

if command -v apt-get >/dev/null 2>&1; then
  FORMAT=deb
elif command -v dnf >/dev/null 2>&1; then
  FORMAT=rpm
else
  fail "neither apt-get nor dnf is available"
fi

LOGDIR_HELPER=/usr/libexec/ellmgate/ellmgate-logdir
SELINUX_MODULE=/usr/share/selinux/packages/ellmgate_logdir.pp
BASE_FILES="/usr/bin/ellmgate-engine /usr/bin/ellmgate-tui /usr/bin/ellmgate-netproxy /usr/lib/ellmgate/ellmgate-enrollment-policy $LOGDIR_HELPER"
DESKTOP_FILES="/usr/bin/ellmgate /usr/share/applications/Ellmgate.desktop /usr/share/metainfo/ai.vindcom.ellmgate.metainfo.xml"
LAUNCH_USER=ellmgate-smoke
BYSTANDER_USER=ellmgate-bystander
APPARMOR_PROFILE=/etc/apparmor.d/ellmgate
APPARMOR_LOADED=/sys/kernel/security/apparmor/profiles
USERNS_RESTRICTION=/proc/sys/kernel/apparmor_restrict_unprivileged_userns
ENGINE_SANDBOX_DIR=/var/tmp/ellmgate-engine-sandbox
[ "$DESKTOP" = no ] || [ "$FORMAT" = deb ] || fail "--desktop is for Debian and Ubuntu only: there is no ellmgate-desktop rpm"

package_file() {
  if [ "$FORMAT" = deb ]; then
    set -- "$2"/"$1"_"$3"_*.deb
  else
    set -- "$2"/"$1"-"$3".*.rpm
  fi
  [ "$#" -eq 1 ] && [ -f "$1" ] || fail "expected exactly one $FORMAT package matching $1"
  printf '%s' "$1"
}

install_files() {
  if [ "$FORMAT" = deb ]; then
    DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends "$@"
  else
    dnf install -y "$@"
  fi
}

reinstall_files() {
  if [ "$FORMAT" = deb ]; then
    DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends --reinstall "$@"
  else
    dnf reinstall -y "$@"
  fi
}

remove_packages() {
  if [ "$FORMAT" = deb ]; then
    DEBIAN_FRONTEND=noninteractive apt-get remove -y "$@"
  else
    dnf remove -y "$@"
  fi
}

installed() {
  if [ "$FORMAT" = deb ]; then
    dpkg-query -W -f='${Status}' "$1" 2>/dev/null | grep -q 'install ok installed'
  else
    rpm -q "$1" >/dev/null 2>&1
  fi
}

prepare_system() {
  if [ "$FORMAT" = deb ]; then
    DEBIAN_FRONTEND=noninteractive apt-get update
    DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends apparmor passwd util-linux
  else
    dnf install -y findutils gawk shadow-utils util-linux
  fi
}

expect_only_logdir_setuid() {
  privileged=$(find /usr /etc -xdev -perm /6000 -path '*ellmgate*' ! -path "$LOGDIR_HELPER" 2>/dev/null || true)
  [ -z "$privileged" ] || fail "an Ellmgate package installed a setuid or setgid file other than $LOGDIR_HELPER: $privileged"
  [ "$(stat -c '%U:%G %a' "$LOGDIR_HELPER")" = "root:root 4755" ] || fail "$LOGDIR_HELPER is not root:root 4755"
  pass "the only setuid Ellmgate file is $LOGDIR_HELPER, root:root 4755"
}

expect_selinux_module_payload() {
  if [ "$FORMAT" = deb ]; then
    [ ! -e "$SELINUX_MODULE" ] || fail "the deb installed the SELinux module $SELINUX_MODULE"
    return 0
  fi
  [ "$(stat -c '%U:%G %a' "$SELINUX_MODULE")" = "root:root 644" ] || fail "$SELINUX_MODULE is not root:root 0644"
  pass "the rpm installed the SELinux module $SELINUX_MODULE"
}

expect_log_folder_lockdown() {
  [ "$(stat -c '%U:%G %a' /var/log/ellmgate)" = "root:root 755" ] || fail "$1 did not make /var/log/ellmgate root-owned 0755"
  expect_only_logdir_setuid
  expect_selinux_module_payload
  sh "$(dirname "$0")/logdir-test.sh"
}

expect_apparmor_profile() {
  [ "$FORMAT" = deb ] || return 0
  if [ ! -f /etc/apparmor.d/abi/4.0 ]; then
    [ ! -e "$APPARMOR_PROFILE" ] || fail "postinst installed $APPARMOR_PROFILE where AppArmor has no userns rule"
    pass "AppArmor here predates user namespace rules, so no profile was installed"
    return 0
  fi
  [ "$(stat -c '%U:%G %a' "$APPARMOR_PROFILE")" = "root:root 644" ] || fail "$APPARMOR_PROFILE is not root:root 0644"
  cmp -s /usr/lib/ellmgate/ellmgate.apparmor "$APPARMOR_PROFILE" || fail "$APPARMOR_PROFILE differs from the packaged profile"
  apparmor_parser --skip-kernel-load --skip-cache --quiet "$APPARMOR_PROFILE" || fail "apparmor_parser rejects $APPARMOR_PROFILE"
  pass "postinst installed $APPARMOR_PROFILE, which grants userns to the Desktop and the engine and parses"
}

expect_versions() {
  for binary in ellmgate-engine ellmgate-tui ellmgate-netproxy; do
    reported=$("/usr/bin/$binary" --version | awk 'NF { last = $NF } END { print last }')
    [ "$reported" = "$1" ] || fail "$binary reports $reported, expected $1"
  done
  pass "ellmgate-engine, ellmgate-tui and ellmgate-netproxy report $1"
}

expect_linked() {
  for binary in "$@"; do
    missing=$(ldd "$binary" 2>&1 | grep 'not found' || true)
    [ -z "$missing" ] || fail "$binary needs libraries the package dependencies did not install: $missing"
  done
  pass "every shared library of $* resolves"
}

expect_headless() {
  [ ! -e /usr/bin/ellmgate ] || fail "the ellmgate package installed the desktop app"
  if ldconfig -p | grep -Eq 'libgtk-3\.so|libwebkit2gtk-4\.1\.so'; then
    fail "installing the ellmgate package pulled in GTK or WebKitGTK"
  fi
  pass "the ellmgate package installed without GTK or WebKitGTK"
}

expect_desktop_pinned() {
  depends=$(dpkg-query -W -f='${Depends}' ellmgate-desktop)
  case $depends in
    "ellmgate (= "*) ;;
    *) fail "ellmgate-desktop does not depend first on one exact ellmgate version: $depends" ;;
  esac
  pass "ellmgate-desktop requires the ellmgate package of the same version"
}

expect_scheme_handler_indexed() {
  cache=/usr/share/applications/mimeinfo.cache
  [ -f "$cache" ] || fail "installing ellmgate-desktop left no $cache, so the ellmgate: scheme has no handler"
  grep -Eq '^x-scheme-handler/ellmgate=([^;]*;)*Ellmgate\.desktop;' "$cache" ||
    fail "$cache does not name Ellmgate.desktop as the ellmgate: scheme handler"
  pass "the desktop-file-utils trigger indexed Ellmgate.desktop for x-scheme-handler/ellmgate"
}

expect_no_user_scheme_registration() {
  home=/tmp/home-desktop
  [ ! -e "$home/.local/share/applications/ellmgate-handler.desktop" ] ||
    fail "the installed Desktop registered the ellmgate: scheme again for its user"
  if grep -Eq 'deep links were not registered|Failed to run OS command' "$home/desktop.log"; then
    fail "the installed Desktop tried to register its deep links at start-up"
  fi
  pass "the installed Desktop left the ellmgate: scheme to the package"
}

stopped() {
  state=$(awk '{print $3}' "/proc/$1/stat" 2>/dev/null || printf 'gone')
  [ "$state" = Z ] || [ "$state" = gone ]
}

install_test_tools() {
  if [ "$FORMAT" = deb ]; then
    DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends dbus gnome-keyring
  else
    dnf install -y dbus-daemon gnome-keyring
  fi
}

pids_of() {
  for proc in /proc/[0-9]*; do
    exe=$(readlink "$proc/exe" 2>/dev/null) || exe=$({ tr '\000' '\n' <"$proc/cmdline"; } 2>/dev/null | head -n 1)
    [ "$exe" = "$1" ] && printf '%s\n' "${proc#/proc/}"
  done
  return 0
}

prepare_keyring_folder() {
  keyring_home=$1
  keyring_user=$2
  shift 2
  for part in .local .local/share .local/share/keyrings; do
    [ -d "$keyring_home/$part" ] || "$@" mkdir -m 0700 "$keyring_home/$part" ||
      fail "$keyring_user could not create $keyring_home/$part for its keyring"
  done
  [ "$(find "$keyring_home/.local/share/keyrings" -prune -user "$keyring_user" -print 2>/dev/null)" = "$keyring_home/.local/share/keyrings" ] ||
    fail "$keyring_home/.local/share/keyrings does not belong to $keyring_user"
}

start_engine() {
  engine_bin=$1
  engine_logs=$2
  engine_user=${3:-root}
  if [ "$engine_user" != root ]; then
    id -u "$engine_user" >/dev/null 2>&1 || useradd --create-home --user-group "$engine_user"
  fi
  engine_home=$(getent passwd "$engine_user" | cut -d: -f6)
  [ -n "$engine_home" ] || fail "$engine_user has no home folder in the account database"
  install -d -o "$engine_user" -g "$(id -gn "$engine_user")" -m 0700 "$engine_logs" "$engine_logs/runtime"
  if [ "$engine_user" = root ]; then
    set --
  else
    set -- setpriv --reuid "$(id -u "$engine_user")" --regid "$(id -g "$engine_user")" --init-groups --
  fi
  prepare_keyring_folder "$engine_home" "$engine_user" "$@"
  engine_socket=$engine_logs/runtime/engine.sock
  "$@" env HOME="$engine_home" XDG_RUNTIME_DIR="$engine_logs/runtime" dbus-run-session -- sh -c '
    printf secret | gnome-keyring-daemon --unlock --components=secrets >"$2" 2>&1
    exec "$1" serve --socket "$3" >"$4"
  ' sh "$engine_bin" "$engine_logs/keyring.log" "$engine_socket" "$engine_logs/engine.stdout" </dev/null >"$engine_logs/engine.log" 2>&1 &
  waited=0
  while [ "$waited" -lt 30 ]; do
    found=$(pids_of "$engine_bin" | head -n 1)
    if [ -n "$found" ] && [ -S "$engine_socket" ] && grep -Fxq "ellmgate engine listening on unix:$engine_socket" "$engine_logs/engine.stdout"; then
      printf '%s' "$found"
      return 0
    fi
    sleep 1
    waited=$((waited + 1))
  done
  cat "$engine_logs/keyring.log" "$engine_logs/engine.stdout" "$engine_logs/engine.log" >&2 || true
  fail "$engine_bin serve did not start, so the stop cannot be checked"
}

owner_of() {
  if [ "$FORMAT" = deb ]; then
    dpkg-query -S "$1" | awk -v path="$1" -F': ' '$2 == path { print $1 }'
  else
    rpm -qf --qf '%{NAME}\n' "$1"
  fi
}

expect_webview() {
  linked=$(ldd /usr/bin/ellmgate)
  if printf '%s\n' "$linked" | grep -q 'libsoup-2\.4'; then fail "the Desktop pulls in libsoup 2"; fi
  resolved=$(printf '%s\n' "$linked" | awk '$1 == "libwebkit2gtk-4.1.so.0" { print $3 }')
  [ -n "$resolved" ] || fail "the Desktop does not resolve libwebkit2gtk-4.1.so.0"
  pass "the Desktop resolves the system WebKitGTK 4.1 at $resolved"
}

expect_verified() {
  [ "$FORMAT" = rpm ] || return 0
  changed=$(rpm -V ellmgate 2>&1 || true)
  [ -z "$changed" ] || fail "rpm -V reports changed files: $changed"
  pass "rpm -V finds every file of ellmgate as packaged"
}

install_launch_tools() {
  DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends xvfb xauth dbus gnome-keyring
  id -u "$LAUNCH_USER" >/dev/null 2>&1 || useradd --create-home --user-group "$LAUNCH_USER"
}

parent_of() {
  sed 's/^.*) //' "/proc/$1/stat" 2>/dev/null | awk '{ print $2 }'
}

expect_sandboxed() {
  web=$1
  desktop=$2
  bwrap=$3
  if tr '\0' '\n' <"/proc/$desktop/environ" | grep -q '^WEBKIT_DISABLE_SANDBOX'; then
    fail "the Desktop runs with the WebKit sandbox switched off"
  fi
  levels=$(awk '/^NSpid:/ { print NF - 1 }' "/proc/$web/status")
  [ "${levels:-1}" -ge 2 ] || fail "WebKitWebProcess $web shares the Desktop's PID namespace, so bubblewrap did not start it"
  for namespace in mnt user; do
    [ "$(readlink "/proc/$web/ns/$namespace")" != "$(readlink "/proc/$desktop/ns/$namespace")" ] ||
      fail "WebKitWebProcess $web shares the Desktop's $namespace namespace"
  done
  ancestor=$web
  through=no
  while [ -n "$ancestor" ] && [ "$ancestor" -gt 1 ] && [ "$ancestor" != "$desktop" ]; do
    [ "$(readlink "/proc/$ancestor/exe" 2>/dev/null)" = "$bwrap" ] && through=yes
    ancestor=$(parent_of "$ancestor")
  done
  [ "$through" = yes ] || fail "no $bwrap process stands between the Desktop and WebKitWebProcess $web"
  privileged=$(stat -c '%A' "$bwrap")
  case $privileged in
    *s* | *S*) fail "$bwrap is setuid or setgid" ;;
  esac
}

web_process_path() {
  candidate=/usr/lib/x86_64-linux-gnu/webkit2gtk-4.1/WebKitWebProcess
  [ -x "$candidate" ] || fail "no system WebKitWebProcess found at $candidate"
  printf '%s' "$candidate"
}

wait_for_process() {
  waited=0
  while [ "$waited" -lt 45 ]; do
    found=$(pids_of "$1" | head -n 1)
    if [ -n "$found" ]; then
      printf '%s' "$found"
      return 0
    fi
    sleep 1
    waited=$((waited + 1))
  done
  return 1
}

stop_launch() {
  kill "$@" 2>/dev/null || true
  waited=0
  while [ "$waited" -lt 15 ] && kill -0 "$LAUNCHER" 2>/dev/null; do
    sleep 1
    waited=$((waited + 1))
  done
  kill -9 "$LAUNCHER" 2>/dev/null || true
  wait "$LAUNCHER" 2>/dev/null || true
  for engine in $(pids_of /usr/bin/ellmgate-engine); do
    kill "$engine" 2>/dev/null || true
  done
  waited=0
  while [ "$waited" -lt 15 ] && [ -n "$(pids_of /usr/bin/ellmgate-engine)" ]; do
    sleep 1
    waited=$((waited + 1))
  done
}

start_desktop() {
  home=$1
  mkdir -p "$home"
  runtime_dir=$(mktemp -d)
  chmod 0700 "$runtime_dir"
  chown "$LAUNCH_USER:$LAUNCH_USER" "$home" "$runtime_dir"
  (
    cd "$home"
    exec env -i HOME="$home" USER="$LAUNCH_USER" LOGNAME="$LAUNCH_USER" SHELL=/bin/sh LANG=C.UTF-8 \
      PATH=/usr/local/bin:/usr/bin:/bin XDG_RUNTIME_DIR="$runtime_dir" \
      setpriv --reuid "$(id -u "$LAUNCH_USER")" --regid "$(id -g "$LAUNCH_USER")" --init-groups -- \
      dbus-run-session -- sh -c "printf secret | gnome-keyring-daemon --unlock --components=secrets >/dev/null 2>&1; exec xvfb-run -a -s '-screen 0 1280x800x24' /usr/bin/ellmgate"
  ) </dev/null >"$home/desktop.log" 2>&1 &
  LAUNCHER=$!
  desktop=$(wait_for_process /usr/bin/ellmgate) || {
    cat "$home/desktop.log" >&2
    fail "the Desktop did not start headless"
  }
}

expect_desktop_launches() {
  install_launch_tools
  web_process=$(web_process_path)
  start_desktop /tmp/home-desktop
  web=$(wait_for_process "$web_process") || {
    cat "$home/desktop.log" >&2
    stop_launch "$desktop"
    fail "no WebKitWebProcess started from $web_process"
  }
  for pid in "$desktop" "$web"; do
    if grep -q 'libsoup-2\.4' "/proc/$pid/maps"; then
      stop_launch "$desktop"
      fail "process $pid maps libsoup 2"
    fi
  done
  bwrap=/usr/bin/bwrap
  sandboxed=$(expect_sandboxed "$web" "$desktop" "$bwrap" 2>&1) || {
    cat "$home/desktop.log" >&2
    stop_launch "$desktop"
    fail "${sandboxed#smoke-test: FAIL: }"
  }
  if [ "$APPARMOR_HOST" = yes ]; then
    label=$(label_of "$desktop")
    [ "$label" = "ellmgate (unconfined)" ] || {
      stop_launch "$desktop"
      fail "the Desktop runs as AppArmor label '$label', not the ellmgate profile"
    }
  fi
  stop_launch "$desktop"
  pass "the Desktop started headless as $LAUNCH_USER, its web process ran from $web_process inside $bwrap in its own PID, mount and user namespaces, and nothing mapped libsoup 2"
}

upgrade_from_legacy() {
  prepare_system
  install_files "$LEGACY_PACKAGE"
  installed ellmgate || fail "the earlier single ellmgate package is not installed"
  [ -f /usr/bin/ellmgate ] || fail "the earlier single ellmgate package did not install the desktop app"
  ELLMGATE_CONSOLE_URL=https://ellmgate.example.com \
    ELLMGATE_PINNED_KEYS=k1_i0AcqmKP3IJDfwws:7oyJqESFKdRpNQ3gCWCgbcP_MYvjjSZ3agiUTuSy6kU \
    /usr/lib/ellmgate/ellmgate-enrollment-policy install /etc/ellmgate root
  policy=$(cat /etc/ellmgate/enrollment.json)
  pass "installed the earlier single package $LEGACY_PACKAGE with a machine policy"

  if [ "$FORMAT" = deb ]; then
    upgrade_legacy_to_desktop
  else
    upgrade_legacy_to_headless
  fi
  for path in $BASE_FILES; do
    [ -f "$path" ] || fail "$path is missing after the upgrade from the single package"
    [ "$(owner_of "$path")" = ellmgate ] || fail "$path is not owned by ellmgate after the upgrade"
  done
  [ -f /etc/ellmgate/enrollment.json ] || fail "upgrading the single package deleted the machine policy"
  [ "$(cat /etc/ellmgate/enrollment.json)" = "$policy" ] || fail "upgrading the single package changed the machine policy"
  expect_versions "$NEW_VERSION"
  pass "upgraded the single ellmgate package in place and the machine policy stayed"
}

upgrade_legacy_to_desktop() {
  install_files "$NEW_BASE" "$NEW_DESKTOP"
  installed ellmgate || fail "the ellmgate package is not installed after the upgrade"
  installed ellmgate-desktop || fail "ellmgate-desktop is not installed after the upgrade"
  for path in $DESKTOP_FILES; do
    [ -f "$path" ] || fail "$path is missing after the upgrade from the single package"
    [ "$(owner_of "$path")" = ellmgate-desktop ] || fail "$path is not owned by ellmgate-desktop after the upgrade"
  done
  expect_linked /usr/bin/ellmgate
  pass "the desktop files moved to ellmgate-desktop"
}

upgrade_legacy_to_headless() {
  install_files "$NEW_BASE"
  installed ellmgate || fail "the ellmgate package is not installed after the upgrade"
  installed ellmgate-desktop && fail "an ellmgate-desktop rpm is installed, but there is none for RHEL"
  for path in $DESKTOP_FILES; do
    [ ! -e "$path" ] || fail "$path is left after upgrading the single package to the headless ellmgate rpm"
  done
  expect_verified
  pass "the headless ellmgate rpm replaced the single package and removed the desktop files"
}

previous_file() {
  set -- "$PREVIOUS_DIR"/"$1"_*.deb
  [ "$#" -eq 1 ] && [ -f "$1" ] || fail "expected exactly one previous deb matching $1"
  printf '%s' "$1"
}

expect_enrolment_record() {
  [ -f /etc/ellmgate/enrollment-record.json ] || fail "$1 removed the machine enrolment record"
  [ "$(cat /etc/ellmgate/enrollment-record.json)" = "$2" ] || fail "$1 changed the machine enrolment record"
}

upgrade_from_previous() {
  [ "$FORMAT" = deb ] || fail "--from-previous tests the apt upgrade of the split packages only"
  previous_base=$(previous_file ellmgate)
  previous_desktop=$(previous_file ellmgate-desktop)
  old_version=$(dpkg-deb -f "$previous_base" Version)
  new_version=$(dpkg-deb -f "$NEW_BASE" Version)
  dpkg --compare-versions "$old_version" lt "$new_version" || fail "the previous ellmgate $old_version is not older than $new_version"
  bound=$(dpkg-deb -f "$NEW_DESKTOP" Breaks | sed -n 's/^ellmgate (<< \(.*\))$/\1/p')
  [ -n "$bound" ] || fail "ellmgate-desktop $new_version does not declare Breaks: ellmgate (<< version)"
  [ "$(dpkg-deb -f "$NEW_DESKTOP" Replaces)" = "ellmgate (<< $bound)" ] || fail "ellmgate-desktop Replaces does not match its Breaks"
  dpkg --compare-versions "$old_version" ge "$bound" || fail "ellmgate-desktop $new_version breaks the split ellmgate $old_version"
  dpkg --compare-versions 0.0.1-1 lt "$bound" || fail "ellmgate-desktop $new_version no longer takes over the single ellmgate package"

  prepare_system
  install_files "$previous_base" "$previous_desktop"
  for name in ellmgate ellmgate-desktop; do
    [ "$(dpkg-query -W -f='${Version}' "$name")" = "$old_version" ] || fail "$name $old_version is not installed"
  done
  printf '{"enrollment":"smoke-test"}\n' >/etc/ellmgate/enrollment-record.json
  chmod 0600 /etc/ellmgate/enrollment-record.json
  record=$(cat /etc/ellmgate/enrollment-record.json)
  mkdir /var/log/ellmgate/4242 /var/log/ellmgate/4243 /var/log/ellmgate/filler
  chown 4243:4243 /var/log/ellmgate/4242 /var/log/ellmgate/4243 /var/log/ellmgate/filler
  pass "installed ellmgate and ellmgate-desktop $old_version with a machine enrolment record"

  dpkg --auto-deconfigure --unpack "$NEW_DESKTOP"
  installed ellmgate || fail "unpacking ellmgate-desktop $new_version deconfigured ellmgate $old_version"
  expect_enrolment_record "unpacking ellmgate-desktop $new_version first" "$record"
  DEBIAN_FRONTEND=noninteractive apt-get install -y --fix-broken --no-install-recommends "$NEW_BASE" "$NEW_DESKTOP"
  for name in ellmgate ellmgate-desktop; do
    [ "$(dpkg-query -W -f='${Version}' "$name")" = "$new_version" ] || fail "$name was not upgraded to $new_version"
    installed "$name" || fail "$name is not configured after the upgrade"
  done
  expect_enrolment_record "the apt upgrade" "$record"
  expect_log_folder_lockdown "the upgrade"
  [ ! -e /var/log/ellmgate/4242 ] || fail "the upgrade kept a log folder uid 4243 created for uid 4242"
  [ ! -e /var/log/ellmgate/filler ] || fail "the upgrade kept an entry uid 4243 created that no account uses"
  [ -d /var/log/ellmgate/4243 ] || fail "the upgrade removed the log folder uid 4243 owns"
  pass "the upgrade removed the log folder held for another uid and the entry no account uses, and kept the owner's own"
  for path in /usr/lib/ellmgate /usr/share/doc/ellmgate /usr/share/doc/ellmgate-desktop; do
    [ "$(stat -c '%U:%G %a' "$path")" = "root:root 755" ] || fail "$path is not root:root 0755"
  done
  pass "the package folders are root:root 0755"
  expect_versions "$NEW_VERSION"
  pass "upgraded ellmgate and ellmgate-desktop from $old_version to $new_version and the machine stayed enrolled"
}

label_of() {
  cat "/proc/$1/attr/apparmor/current" 2>/dev/null || cat "/proc/$1/attr/current" 2>/dev/null || printf 'gone'
}

as_launch_user() {
  setpriv --reuid "$(id -u "$LAUNCH_USER")" --regid "$(id -g "$LAUNCH_USER")" --init-groups -- "$@"
}

expect_userns_restricted() {
  [ "$(cat "$USERNS_RESTRICTION" 2>/dev/null)" = 1 ] ||
    fail "kernel.apparmor_restrict_unprivileged_userns is not 1, so this host cannot test the AppArmor profile"
  pass "AppArmor restricts unprivileged user namespaces on this host"
}

expect_profiles_loaded() {
  aa-status >/tmp/aa-status.log 2>&1 || {
    cat /tmp/aa-status.log >&2
    fail "aa-status reports that AppArmor is not enabled"
  }
  for profile in ellmgate ellmgate-engine; do
    grep -qx "$profile (unconfined)" "$APPARMOR_LOADED" || fail "the kernel has not loaded the $profile profile"
    grep -Eq "^[[:space:]]+$profile\$" /tmp/aa-status.log || fail "aa-status does not list the $profile profile"
  done
  pass "aa-status lists the ellmgate and ellmgate-engine profiles and the kernel has loaded both"
}

expect_engine_attached() {
  running=$(start_engine /usr/bin/ellmgate-engine /tmp/home-apparmor)
  label=$(label_of "$running")
  kill "$running" 2>/dev/null || true
  [ "$label" = "ellmgate-engine (unconfined)" ] ||
    fail "/usr/bin/ellmgate-engine runs as AppArmor label '$label', not the ellmgate-engine profile"
  mkdir -p /tmp/other-apparmor
  cp /usr/bin/ellmgate-engine /tmp/other-apparmor/ellmgate-engine
  bystander=$(start_engine /tmp/other-apparmor/ellmgate-engine /tmp/home-other-apparmor "$BYSTANDER_USER")
  label=$(label_of "$bystander")
  kill "$bystander" 2>/dev/null || true
  [ "$label" = unconfined ] || fail "a copy of the engine outside /usr/bin runs as AppArmor label '$label', not unconfined"
  pass "the installed engine runs under the ellmgate-engine profile and a copy elsewhere stays unconfined"
}

engine_sandbox() {
  sandbox_home=$(getent passwd "$LAUNCH_USER" | cut -d: -f6)
  "$@" setpriv --reuid "$(id -u "$LAUNCH_USER")" --regid "$(id -g "$LAUNCH_USER")" --init-groups -- \
    /bin/sh -c 'exec "$@"' sh /usr/bin/bwrap \
    --die-with-parent --new-session --unshare-pid --unshare-uts --unshare-ipc --unshare-cgroup-try \
    --proc /proc --dev /dev --ro-bind / / --tmpfs /run --tmpfs "$sandbox_home" \
    --bind "$ENGINE_SANDBOX_DIR" "$ENGINE_SANDBOX_DIR" --tmpfs /tmp --unshare-net \
    --setenv HOME "$sandbox_home" --chdir "$ENGINE_SANDBOX_DIR" \
    -- /bin/sh -c 'readlink /proc/self/ns/user >ran-in-sandbox'
}

expect_engine_sandbox() {
  outer=$(readlink /proc/1/ns/user)
  rm -rf "$ENGINE_SANDBOX_DIR"
  install -d -o "$LAUNCH_USER" -g "$LAUNCH_USER" -m 0700 "$ENGINE_SANDBOX_DIR"
  if grep -q '^bwrap' "$APPARMOR_LOADED"; then
    pass "bubblewrap has its own AppArmor profile on this host, so the unconfined control is left to unshare"
  else
    if engine_sandbox >/tmp/engine-sandbox-control.log 2>&1 || [ -e "$ENGINE_SANDBOX_DIR/ran-in-sandbox" ]; then
      fail "bubblewrap built the engine sandbox outside the ellmgate-engine profile, so this host does not test the profile"
    fi
    pass "outside the ellmgate-engine profile bubblewrap is refused: $(tail -n 1 /tmp/engine-sandbox-control.log)"
  fi
  engine_sandbox aa-exec -p ellmgate-engine -- >/tmp/engine-sandbox.log 2>&1 || {
    cat /tmp/engine-sandbox.log >&2
    fail "bubblewrap could not build the engine sandbox under the ellmgate-engine profile"
  }
  inner=$(cat "$ENGINE_SANDBOX_DIR/ran-in-sandbox" 2>/dev/null || true)
  [ -n "$inner" ] || fail "the command in the engine sandbox did not run"
  [ "$inner" != "$outer" ] || fail "the command in the engine sandbox shares the host user namespace"
  rm -rf "$ENGINE_SANDBOX_DIR"
  pass "bubblewrap, started from the ellmgate-engine profile with the engine's strict sandbox arguments, ran a command as $LAUNCH_USER in its own user namespace"
}

expect_unrelated_userns_refused() {
  if as_launch_user unshare --user --map-root-user /bin/true >/tmp/unshare.log 2>&1; then
    fail "unshare created a user namespace as $LAUNCH_USER, so AppArmor does not restrict other binaries"
  fi
  pass "an unrelated binary is still refused a user namespace: $(tail -n 1 /tmp/unshare.log)"
}

apparmor_host_test() {
  [ "$FORMAT" = deb ] || fail "--apparmor-host tests the deb packages on an Ubuntu host"
  [ "$(id -u)" = 0 ] || fail "--apparmor-host installs packages on this host and must run as root"
  expect_userns_restricted
  prepare_system
  install_files "$NEW_BASE" "$NEW_DESKTOP"
  installed ellmgate || fail "the ellmgate package is not installed"
  installed ellmgate-desktop || fail "ellmgate-desktop is not installed"
  expect_apparmor_profile
  expect_profiles_loaded
  install_test_tools
  install_launch_tools
  expect_engine_attached
  expect_engine_sandbox
  expect_unrelated_userns_refused
  expect_desktop_launches
  expect_no_user_scheme_registration
  expect_userns_restricted
  remove_packages ellmgate
  for profile in ellmgate ellmgate-engine; do
    if grep -q "^$profile (" "$APPARMOR_LOADED"; then fail "removing ellmgate left the $profile profile loaded"; fi
  done
  [ ! -e "$APPARMOR_PROFILE" ] || fail "removing ellmgate left $APPARMOR_PROFILE"
  pass "with user namespaces restricted, the profile let the engine sandbox and the Desktop's WebKit sandbox run, and removal unloaded it"
}

NEW_BASE=$(package_file ellmgate "$NEW_DIR" "$NEW_VERSION")
if [ "$APPARMOR_HOST" = yes ]; then
  NEW_DESKTOP=$(package_file ellmgate-desktop "$NEW_DIR" "$NEW_VERSION")
  apparmor_host_test
  exit 0
fi
if [ -n "$LEGACY_PACKAGE" ]; then
  [ -f "$LEGACY_PACKAGE" ] || fail "$LEGACY_PACKAGE does not exist"
  if [ "$FORMAT" = deb ]; then
    NEW_DESKTOP=$(package_file ellmgate-desktop "$NEW_DIR" "$NEW_VERSION")
  fi
  upgrade_from_legacy
  exit 0
fi
if [ -n "$PREVIOUS_DIR" ]; then
  NEW_DESKTOP=$(package_file ellmgate-desktop "$NEW_DIR" "$NEW_VERSION")
  upgrade_from_previous
  exit 0
fi
OLD_BASE=$(package_file ellmgate "$OLD_DIR" "$OLD_VERSION")
if [ "$DESKTOP" = yes ]; then
  OLD_DESKTOP=$(package_file ellmgate-desktop "$OLD_DIR" "$OLD_VERSION")
  NEW_DESKTOP=$(package_file ellmgate-desktop "$NEW_DIR" "$NEW_VERSION")
fi

prepare_system
install_files "$OLD_BASE"
installed ellmgate || fail "the ellmgate package is not installed"
for path in $BASE_FILES; do
  [ -f "$path" ] || fail "$path is missing"
done
[ "$(stat -c '%U:%G %a' /usr/bin/ellmgate-engine)" = "root:root 755" ] || fail "the engine is not root-owned 0755"
[ "$(stat -c '%U:%G %a' /etc/ellmgate)" = "root:root 755" ] || fail "postinst did not prepare /etc/ellmgate"
expect_log_folder_lockdown postinst
[ -z "$(find / -xdev -name '*schema*.json' -path '*ellmgate*' 2>/dev/null)" ] || fail "an engine config schema was installed"
expect_headless
expect_apparmor_profile
expect_linked /usr/bin/ellmgate-engine /usr/bin/ellmgate-tui /usr/bin/ellmgate-netproxy
expect_verified
pass "installed $OLD_BASE"
expect_versions "$OLD_VERSION"

if [ "$DESKTOP" = yes ]; then
  install_files "$OLD_DESKTOP"
  installed ellmgate-desktop || fail "ellmgate-desktop is not installed"
  for path in $DESKTOP_FILES; do
    [ -f "$path" ] || fail "$path is missing"
  done
  [ "$(stat -c '%U:%G %a' /usr/bin/ellmgate)" = "root:root 755" ] || fail "the desktop app is not root-owned 0755"
  expect_only_logdir_setuid
  expect_linked /usr/bin/ellmgate
  expect_desktop_pinned
  expect_scheme_handler_indexed
  expect_webview
  pass "installed $OLD_DESKTOP"
fi

install_test_tools
mkdir -p /tmp/other
cp /usr/bin/ellmgate-engine /tmp/other/ellmgate-engine
running=$(start_engine /usr/bin/ellmgate-engine /tmp/home-installed)
bystander=$(start_engine /tmp/other/ellmgate-engine /tmp/home-other "$BYSTANDER_USER")

if [ "$DESKTOP" = yes ]; then
  set -- "$NEW_BASE" "$NEW_DESKTOP"
else
  set -- "$NEW_BASE"
fi
if [ "$OLD_VERSION" = "$NEW_VERSION" ]; then
  reinstall_files "$@"
else
  install_files "$@"
fi
installed ellmgate || fail "the ellmgate package is not installed after the upgrade"
if [ "$DESKTOP" = yes ]; then
  installed ellmgate-desktop || fail "ellmgate-desktop is not installed after the upgrade"
fi
stopped "$running" || fail "the upgrade left the installed engine (pid $running) running"
stopped "$bystander" && fail "the upgrade stopped an engine that is not the installed one"
pass "the upgrade stopped the installed engine and left other processes alone"
expect_versions "$NEW_VERSION"

running=$(start_engine /usr/bin/ellmgate-engine /tmp/home-installed)
remove_packages ellmgate
stopped "$running" || fail "the uninstall left the engine (pid $running) running"
installed ellmgate && fail "the ellmgate package is still installed"
installed ellmgate-desktop && fail "ellmgate-desktop is still installed without the ellmgate package"
for path in $BASE_FILES $DESKTOP_FILES /usr/lib/ellmgate "$APPARMOR_PROFILE"; do
  [ ! -e "$path" ] || fail "$path is left after the uninstall"
done
[ -d /etc/ellmgate ] || fail "removing the package deleted the machine policy folder /etc/ellmgate"
[ -d /var/log/ellmgate ] || fail "removing the package deleted the machine log folder /var/log/ellmgate"
pass "removal stopped the engine and kept /etc/ellmgate and /var/log/ellmgate"

if [ "$FORMAT" = deb ]; then
  DEBIAN_FRONTEND=noninteractive apt-get purge -y ellmgate
  [ ! -e /etc/ellmgate ] || fail "purge left /etc/ellmgate"
  [ -d /var/log/ellmgate ] || fail "purge deleted the machine log folder /var/log/ellmgate"
  pass "purge removed /etc/ellmgate and kept /var/log/ellmgate"
fi
kill "$bystander" 2>/dev/null || true
pass "uninstalled and stopped the engine"

#!/bin/sh
set -eu

usage() {
  printf 'usage: check-module.sh MODULE_PP\n' >&2
  exit 2
}

fail() {
  printf 'check-module: FAIL: %s\n' "$1" >&2
  exit 1
}

pass() {
  printf 'check-module: ok: %s\n' "$1"
}

[ "$#" -eq 1 ] || usage
PACKAGE=$1
MODULE=ellmgate_logdir
[ -f "$PACKAGE" ] || fail "$PACKAGE is not a file"

dnf install -y --setopt=install_weak_deps=False selinux-policy-targeted policycoreutils setools-console >/dev/null

semodule -n -i "$PACKAGE" || fail "semodule rejects $PACKAGE against the targeted policy"
semodule -l | grep -qx "${MODULE}" || semodule -l | grep -q "^${MODULE}[[:space:]]" || fail "$MODULE is not listed after semodule -i"
pass "$MODULE links into the $(rpm -q --qf '%{VERSION}-%{RELEASE}' selinux-policy-targeted) targeted policy"

POLICY=$(find /etc/selinux/targeted/policy -name 'policy.*' -type f | sort | tail -n 1)
[ -n "$POLICY" ] || fail "no compiled targeted policy was written"

allowed() {
  [ -n "$(sesearch -A -s "$1" -t "$2" -c "$3" -p "$4" "$POLICY" 2>/dev/null)" ]
}

expect_allowed() {
  allowed "$1" "$2" "$3" "$4" || fail "$1 is not allowed $4 on $2:$3"
}

expect_denied() {
  ! allowed "$1" "$2" "$3" "$4" || fail "$1 is allowed $4 on $2:$3"
}

for user in user_t staff_t; do
  transition=$(sesearch -T -s "$user" -t ellmgate_logdir_exec_t -c process "$POLICY" 2>/dev/null)
  printf '%s\n' "$transition" | grep -q 'ellmgate_logdir_t' || fail "$user does not transition to ellmgate_logdir_t when it runs the helper"
  expect_allowed "$user" ellmgate_logdir_exec_t file execute
  expect_allowed "$user" ellmgate_logdir_t process transition
  expect_allowed "$user" ellmgate_log_t dir add_name
  expect_allowed "$user" ellmgate_log_t file create
  expect_allowed "$user" ellmgate_log_t file append
  expect_allowed "$user" ellmgate_log_t file link
  expect_denied "$user" ellmgate_log_t dir create
  expect_denied "$user" ellmgate_log_t dir rmdir
  expect_denied "$user" var_log_t dir add_name
  pass "$user runs the helper in ellmgate_logdir_t and may write files, but not create folders, in ellmgate_log_t"
done

expect_allowed ellmgate_logdir_t ellmgate_log_t dir create
expect_allowed ellmgate_logdir_t ellmgate_log_t dir add_name
expect_allowed ellmgate_logdir_t ellmgate_log_t dir setattr
expect_allowed ellmgate_logdir_t ellmgate_log_t dir rmdir
expect_allowed ellmgate_logdir_t ellmgate_log_t file read
expect_allowed ellmgate_logdir_t ellmgate_logdir_t capability chown
expect_allowed ellmgate_logdir_t ellmgate_logdir_t capability setuid
expect_denied ellmgate_logdir_t ellmgate_logdir_t capability dac_override
expect_denied ellmgate_logdir_t ellmgate_logdir_t capability fowner
expect_denied ellmgate_logdir_t ellmgate_log_t file create
expect_denied ellmgate_logdir_t ellmgate_log_t file write
expect_denied ellmgate_logdir_t var_log_t dir add_name
expect_denied ellmgate_logdir_t etc_t file write
pass "ellmgate_logdir_t may create and hand over folders and read the marker in ellmgate_log_t only, with chown and setuid and no override capability"

context_of() {
  matchpathcon -n "$1" 2>/dev/null | awk -F: '{ print $3 }'
}

[ "$(context_of /var/log/ellmgate)" = ellmgate_log_t ] || fail "/var/log/ellmgate is not labelled ellmgate_log_t"
[ "$(context_of /var/log/ellmgate/1000)" = ellmgate_log_t ] || fail "/var/log/ellmgate/1000 is not labelled ellmgate_log_t"
[ "$(context_of /var/log/ellmgate/.ellmgate-machine-logs)" = ellmgate_log_t ] || fail "the marker is not labelled ellmgate_log_t"
[ "$(context_of /usr/libexec/ellmgate/ellmgate-logdir)" = ellmgate_logdir_exec_t ] || fail "the helper is not labelled ellmgate_logdir_exec_t"
[ "$(context_of /usr/libexec/ellmgate/other)" = bin_t ] || fail "the module relabels other files in /usr/libexec/ellmgate"
pass "file contexts label /var/log/ellmgate, its folders and only the helper"

semodule -n -r "$MODULE" || fail "semodule cannot remove $MODULE"
if semodule -l | grep -q "^${MODULE}$\|^${MODULE}[[:space:]]"; then
  fail "$MODULE is still listed after semodule -r"
fi
pass "$MODULE is removed cleanly"

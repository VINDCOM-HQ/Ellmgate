#!/usr/bin/env bash
set -uo pipefail

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO="$(cd "$HERE/../.." && pwd)"

fails=0
pass() { echo "  ok: $1"; }
bad() {
  echo "  FAIL: $1"
  fails=$((fails + 1))
}

caller_identifiers() {
  sed -nE 's/.*"(au\.com\.ellmgate\.[a-z.]+)".*/\1/p' \
    "$REPO/packages/ellmgate-tui/crates/ellmgate-tui/build.rs" \
    "$REPO/packages/desktop/scripts/predev.ts" \
    "$REPO/packages/desktop/scripts/prepare.ts" \
    "$REPO/packages/desktop/src-tauri/tauri.prod.conf.json"
  sed -nE 's/^IDENTIFIER="\$\{2:-([^}]+)\}".*/\1/p' \
    "$REPO/packages/ellmgate-tui/scripts/sign-dev-binary.sh"
}

allowed_callers="$(sed -n '/^let ALLOWED_CALLER_IDS = \[/,/^\]/p' "$HERE/main.swift")"
callers="$(caller_identifiers | tr -d '\r' | sort -u)"
[[ -n "$callers" ]] && pass "found the identifiers real callers are signed with" || bad "no caller identifiers found"
for id in $callers; do
  if grep -Fq "\"$id\"" <<<"$allowed_callers"; then
    pass "caller check allows $id"
  else
    bad "caller check would reject the real caller $id"
  fi
done
grep -Fq "com.vindcom.ellmgate.cli" "$HERE/main.swift" && bad "caller check still pins the retired com.vindcom.ellmgate.cli" || pass "retired CLI identifier is gone"
grep -Fq "ELLMGATE_KEYCHAIN_EXPECTED_" "$HERE/main.swift" && bad "the caller environment can re-pin the caller check" || pass "the caller environment cannot re-pin the caller check"
dev_identifier="$(sed -nE 's/.*"identifier": *"(au\.com\.ellmgate\.[a-z.]+)".*/\1/p' \
  "$REPO/packages/desktop/src-tauri/tauri.conf.json" | tr -d '\r')"
[[ -n "$dev_identifier" ]] && pass "found the development Desktop identifier" || bad "no development Desktop identifier found"
if [[ -n "$dev_identifier" ]] && grep -Fq "\"$dev_identifier\"" <<<"$allowed_callers"; then
  bad "caller check allows the development-only identifier $dev_identifier"
else
  pass "caller check refuses the development-only identifier $dev_identifier"
fi
release_team="$(sed -nE 's/.*"releaseTeamId": *"([A-Z0-9]{10})".*/\1/p' \
  "$REPO/packages/platform-core/test/fixtures/keychain-helper/designated-requirement.json" | tr -d '\r')"
[[ -n "$release_team" ]] && pass "read the release team from the shared fixture" || bad "no release team in the shared fixture"
grep -Fxq "let EXPECTED_CALLER_TEAM = \"$release_team\"" "$HERE/main.swift" && pass "caller check pins the release team" || bad "caller check does not pin the release team"

release_source="$(sed '/^ *#if DEBUG/,/^ *#endif/d' "$HERE/main.swift")"
if grep -Eq "ELLMGATE_MANAGED_CONFIG_DIR|ELLMGATE_KEYCHAIN_CAP_TOKEN_FILE|ELLMGATE_MANAGED_DIR_NAME|ENV_MANAGED_CONFIG_DIR|ENV_CAP_TOKEN_FILE" <<<"$release_source"; then
  bad "a release build still reads a token or managed folder path from the environment"
else
  pass "a release build takes the token path only from the account's user root"
fi
grep -Fq 'let USER_ROOT_RELATIVE_PATH = "Library/Application Support/ellmgate"' "$HERE/main.swift" && grep -Fq 'let MANAGED_FOLDER_NAME = "managed"' "$HERE/main.swift" && pass "the release token lives in the user root's managed folder" || bad "the release token path is not the user root's managed folder"

store_block="$(sed -n '/^case "store":/,/^case "load":/p' "$HERE/main.swift")"
grep -Fq "readDataToEndOfFile()" <<<"$store_block" && pass "store reads the secret from stdin" || bad "store does not read the secret from stdin"
if grep -Eq "removeLast|trimming|0x0A|0x0D" <<<"$store_block"; then
  bad "store alters the secret bytes it read from stdin"
else
  pass "store keeps the secret byte-exact"
fi

if [[ "$(uname -s)" != "Darwin" ]]; then
  echo "SKIP: keychain-helper authz behaviour tests require macOS (got $(uname -s))"
  if [[ "$fails" -eq 0 ]]; then
    echo "ALL STATIC CHECKS PASS"
    exit 0
  fi
  echo "$fails CHECK(S) FAILED"
  exit 1
fi

WORK="$(mktemp -d)"
trap 'rm -rf "$WORK"' EXIT

HELPER="$WORK/ellmgate-keychain-helper"
echo "Compiling helper (unsigned, DEBUG so the test token folder override applies) -> $HELPER"
xcrun swiftc -O -D DEBUG -framework Security -framework Foundation "$HERE/main.swift" -o "$HELPER"

MANAGED="$WORK/managed"
mkdir -p "$MANAGED"
export ELLMGATE_MANAGED_CONFIG_DIR="$MANAGED"
TOKEN_FILE="$MANAGED/.keychain-helper-token"

SERVICE="ellmgate-authztest-$$"
ACCOUNT="unit"

run_load() {
  "$HELPER" load "$SERVICE" "$ACCOUNT"
}

unset ELLMGATE_KEYCHAIN_ENFORCE || true
unset ELLMGATE_KEYCHAIN_CAP_TOKEN || true
rm -f "$TOKEN_FILE"
out="$("$HELPER" load "$SERVICE" "$ACCOUNT" 2>/dev/null)"
code=$?
if [[ "$code" -ne 3 ]]; then pass "default-OFF does not deny (exit $code)"; else bad "default-OFF wrongly denied"; fi

"$HELPER" load "$SERVICE" >/dev/null 2>&1
[[ $? -eq 2 ]] && pass "usage error -> exit 2" || bad "usage error did not exit 2"

TOKEN="$(openssl rand -hex 32)"
umask 077
printf '%s\n' "$TOKEN" >"$TOKEN_FILE"
chmod 0600 "$TOKEN_FILE"

unset ELLMGATE_KEYCHAIN_CAP_TOKEN || true
out="$("$HELPER" load "$SERVICE" "$ACCOUNT" 2>/dev/null)"
code=$?
if [[ "$code" -eq 3 && -z "$out" ]]; then pass "bootstrapped + no token -> deny (exit 3, empty stdout)"; else bad "expected deny exit 3 empty stdout, got exit $code stdout='$out'"; fi

ELLMGATE_KEYCHAIN_CAP_TOKEN="not-the-token" "$HELPER" load "$SERVICE" "$ACCOUNT" >/dev/null 2>&1
[[ $? -eq 3 ]] && pass "wrong token -> deny (exit 3)" || bad "wrong token did not deny"

chmod 0644 "$TOKEN_FILE"
ELLMGATE_KEYCHAIN_CAP_TOKEN="$TOKEN" "$HELPER" load "$SERVICE" "$ACCOUNT" >/dev/null 2>&1
[[ $? -eq 3 ]] && pass "0644 token file -> deny" || bad "0644 token file was accepted"
chmod 0600 "$TOKEN_FILE"

REAL="$WORK/real-token"
printf '%s\n' "$TOKEN" >"$REAL"; chmod 0600 "$REAL"
rm -f "$TOKEN_FILE"; ln -s "$REAL" "$TOKEN_FILE"
ELLMGATE_KEYCHAIN_CAP_TOKEN="$TOKEN" "$HELPER" load "$SERVICE" "$ACCOUNT" >/dev/null 2>&1
[[ $? -eq 3 ]] && pass "symlink token file -> deny" || bad "symlink token file was accepted"
rm -f "$TOKEN_FILE"; printf '%s\n' "$TOKEN" >"$TOKEN_FILE"; chmod 0600 "$TOKEN_FILE"

out="$(ELLMGATE_KEYCHAIN_CAP_TOKEN="$TOKEN" "$HELPER" load "$SERVICE" "$ACCOUNT" 2>/dev/null)"
code=$?
[[ "$code" -ne 3 ]] && pass "valid token -> allowed past guard (exit $code)" || bad "valid token wrongly denied"

if printf 'secret-value' | ELLMGATE_KEYCHAIN_CAP_TOKEN="$TOKEN" "$HELPER" store "$SERVICE" "$ACCOUNT" 2>/dev/null; then
  got="$(ELLMGATE_KEYCHAIN_CAP_TOKEN="$TOKEN" "$HELPER" load "$SERVICE" "$ACCOUNT" 2>/dev/null)"
  [[ "$got" == "secret-value" ]] && pass "store/load round-trip works when authorized" || bad "round-trip mismatch (got '$got')"
  ELLMGATE_KEYCHAIN_CAP_TOKEN="$TOKEN" "$HELPER" delete "$SERVICE" "$ACCOUNT" >/dev/null 2>&1
else
  echo "  note: keychain store unavailable in this session (locked/headless) — skipped round-trip"
fi

BYTES_IN="$WORK/bytes-in"
BYTES_OUT="$WORK/bytes-out"
printf 'line-one\r\n\n' >"$BYTES_IN"
if ELLMGATE_KEYCHAIN_CAP_TOKEN="$TOKEN" "$HELPER" store "$SERVICE" "$ACCOUNT" <"$BYTES_IN" 2>/dev/null; then
  ELLMGATE_KEYCHAIN_CAP_TOKEN="$TOKEN" "$HELPER" load "$SERVICE" "$ACCOUNT" >"$BYTES_OUT" 2>/dev/null
  cmp -s "$BYTES_IN" "$BYTES_OUT" && pass "a secret ending in CR LF LF round-trips byte-exact" || bad "trailing CR/LF bytes were altered on store or load"
  ELLMGATE_KEYCHAIN_CAP_TOKEN="$TOKEN" "$HELPER" delete "$SERVICE" "$ACCOUNT" >/dev/null 2>&1
else
  echo "  note: keychain store unavailable in this session (locked/headless) — skipped byte-exact round-trip"
fi

echo
if [[ "$fails" -eq 0 ]]; then
  echo "ALL PASS"
  exit 0
else
  echo "$fails CHECK(S) FAILED"
  exit 1
fi

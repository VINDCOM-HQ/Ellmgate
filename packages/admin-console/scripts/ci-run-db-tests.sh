#!/usr/bin/env bash
set -euo pipefail

: "${DB_TEST_ADMIN_URL:?DB_TEST_ADMIN_URL must point at a throwaway Postgres database whose role can CREATE DATABASE}"
LOG_DIR="${DB_TEST_LOG_DIR:-${RUNNER_TEMP:-$(pwd)}/db-test-logs}"
mkdir -p "$LOG_DIR"

db_url() {
  printf '%s' "$DB_TEST_ADMIN_URL" | sed "s#/[^/?]*\(?.*\)\{0,1\}\$#/$1\1#"
}

create_db() {
  case "$1" in *_test) ;; *) echo "refusing: database name must end in _test" >&2; exit 2 ;; esac
  local existing
  existing="$(psql "$DB_TEST_ADMIN_URL" -At -c "SELECT 1 FROM pg_database WHERE datname = '$1'")"
  if [[ "${DB_TEST_REUSE:-0}" != "1" || -z "$existing" ]]; then
    psql "$DB_TEST_ADMIN_URL" -q -v ON_ERROR_STOP=1 \
      -c "DROP DATABASE IF EXISTS $1 WITH (FORCE)" -c "CREATE DATABASE $1" >/dev/null
  fi
  psql "$(db_url "$1")" -q -v ON_ERROR_STOP=1 -c "CREATE EXTENSION IF NOT EXISTS vector" >/dev/null
  db_url "$1"
}

run_no_skip() {
  local label="$1"
  shift
  local log="$LOG_DIR/$label.log"
  echo "::group::$label"
  printf 'Running %s\n' "$@"
  set +e
  bun test --isolate "$@" >"$log" 2>&1
  local status=$?
  set -e
  grep -E '^\(fail\)|^ *[0-9]+ (pass|fail|skip)$|^Ran' "$log" || true
  echo "::endgroup::"
  if grep -Eq '^ *[1-9][0-9]* skip$' "$log"; then
    echo "::error::$label: a database test skipped instead of running (log: $log)"
    return 1
  fi
  if [[ $status -ne 0 ]]; then
    echo "::error::$label failed (log: $log)"
    grep -E -B2 -A20 '^error:|^\(fail\)' "$log" | grep -vE '^\{"' | head -80 || true
  fi
  return "$status"
}

database_gated() {
  run_no_skip database-gated \
    src/lib/server/agent-registration-revoke.migration.test.ts \
    src/lib/server/auto-migrate.idempotency.test.ts \
    src/lib/server/config-etag.integration.test.ts \
    src/lib/server/local-admin.integration.test.ts \
    src/lib/server/local-issuer.test.ts \
    src/lib/server/mcp-approval.migration-heal.test.ts \
    src/lib/server/mcp-presence-grants.migration-heal.test.ts \
    src/lib/server/oidc-authz.integration.test.ts \
    src/routes/api/v1/device/config/head-get-etag-parity.integration.test.ts \
    src/routes/api/v1/device/heartbeats/server.integration.test.ts \
    src/schema/mcp-control-plane.migration.test.ts \
    src/schema/mcp-foreign-tenant-controls.test.ts \
    src/schema/mcp-stdio-decommission.migration.test.ts
}

dedicated() {
  local usage usage_ledger observability observability_migration audit_chain enrollment enrollment_keys
  local snake_case trace_span gateway_log status=0

  usage="$(create_db usage_migration_test)"
  USAGE_MIGRATION_TEST_DATABASE_URL="$usage" DATABASE_URL="$usage" run_no_skip usage-migration \
    scripts/migration-boot-scenarios.pg.test.ts \
    scripts/token-usage-daily-nulls-not-distinct.pg.test.ts \
    scripts/usage-accounting-upgrade.pg.test.ts || status=1

  usage_ledger="$(create_db usage_ledger_test)"
  DATABASE_URL="$usage_ledger" bun run db:migrate >"$LOG_DIR/usage-ledger-migrate.log" 2>&1
  USAGE_MIGRATION_TEST_DATABASE_URL="$usage_ledger" DATABASE_URL="$usage_ledger" run_no_skip usage-ledger \
    src/lib/server/token-limit-reservation.pg.test.ts \
    src/lib/server/usage-ledger.pg.test.ts || status=1

  observability="$(create_db observability_test)"
  DATABASE_URL="$observability" bun run db:migrate >"$LOG_DIR/observability-migrate.log" 2>&1
  OBSERVABILITY_TEST_DATABASE_URL="$observability" DATABASE_URL="$observability" run_no_skip observability \
    scripts/telemetry-integrity.pg.test.ts \
    src/lib/server/siem-export-queue.pg.test.ts \
    src/lib/server/advisory-lock.test.ts \
    src/lib/server/observability-sql.test.ts || status=1

  observability_migration="$(create_db observability_migration_test)"
  OBSERVABILITY_MIGRATION_TEST_DATABASE_URL="$observability_migration" run_no_skip observability-migration \
    scripts/observability-pipelines.pg.test.ts || status=1

  audit_chain="$(create_db audit_chain_test)"
  AUDIT_CHAIN_TEST_DATABASE_URL="$audit_chain" run_no_skip audit-chain \
    scripts/audit-trail-hash-chain.pg.test.ts || status=1

  enrollment="$(create_db enrollment_migration_test)"
  ENROLLMENT_MIGRATION_TEST_DATABASE_URL="$enrollment" run_no_skip enrollment-migration \
    scripts/enrollment-device-binding.pg.test.ts || status=1

  enrollment_keys="$(create_db enrollment_user_keys_test)"
  ENROLLMENT_MIGRATION_TEST_DATABASE_URL="$enrollment_keys" DATABASE_URL="$enrollment_keys" run_no_skip enrollment-user-keys \
    scripts/enrollment-user-keys.pg.test.ts || status=1

  snake_case="$(create_db snake_case_values_test)"
  SNAKE_CASE_VALUES_MIGRATION_TEST_DATABASE_URL="$snake_case" run_no_skip snake-case-values \
    scripts/snake-case-values.pg.test.ts || status=1

  trace_span="$(create_db trace_span_migration_test)"
  TRACE_SPAN_MIGRATION_TEST_DATABASE_URL="$trace_span" run_no_skip trace-span-camel-attributes \
    scripts/trace-span-camel-attributes.pg.test.ts || status=1

  gateway_log="$(create_db gateway_request_log_test)"
  GATEWAY_REQUEST_LOG_SURFACE_MIGRATION_TEST_DATABASE_URL="$gateway_log" run_no_skip gateway-request-log \
    scripts/gateway-request-log-pg-fixture.test.ts \
    scripts/gateway-request-log-native-surfaces.pg.test.ts \
    scripts/gateway-request-log-runtime-surfaces.pg.test.ts || status=1

  return "$status"
}

case "${1:-}" in
  database-gated) database_gated ;;
  dedicated) dedicated ;;
  *) echo "usage: $0 database-gated|dedicated" >&2; exit 2 ;;
esac

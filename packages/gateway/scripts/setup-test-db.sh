#!/usr/bin/env bash
set -euo pipefail

ADMIN_URL="${ADMIN_URL:-postgres://postgres@localhost:5432/postgres}"
TEST_ROLE="${TEST_ROLE:-ellmgate_test}"
TEST_PASS="${TEST_PASS:-ellmgate_test}"
TEST_DB="${TEST_DB:-gateway_test}"
HOSTPORT="${HOSTPORT:-localhost:5432}"
HERE="$(cd "$(dirname "$0")/.." && pwd)"

echo "==> Ensuring non-superuser role '$TEST_ROLE'"
psql "$ADMIN_URL" -v ON_ERROR_STOP=1 -q <<SQL
DO \$\$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname='$TEST_ROLE') THEN
    CREATE ROLE $TEST_ROLE LOGIN PASSWORD '$TEST_PASS' NOSUPERUSER NOCREATEDB NOBYPASSRLS;
  END IF;
END \$\$;
SQL

echo "==> Recreating database '$TEST_DB' owned by '$TEST_ROLE'"
psql "$ADMIN_URL" -v ON_ERROR_STOP=1 -q -c "DROP DATABASE IF EXISTS $TEST_DB;" \
                                          -c "CREATE DATABASE $TEST_DB OWNER $TEST_ROLE;"

TEST_URL="postgres://${TEST_ROLE}:${TEST_PASS}@${HOSTPORT}/${TEST_DB}"

echo "==> Applying migrations as '$TEST_ROLE' (validates non-superuser RLS migration path)"
for f in "$HERE"/migrations/*.sql; do
  echo "    $(basename "$f")"
  psql "$TEST_URL" -v ON_ERROR_STOP=1 -q -f "$f"
done

echo ""
echo "Test DB ready. Run the integration suite with:"
echo "  GATEWAY_TEST_DATABASE_URL=$TEST_URL cargo test --tests -- --include-ignored"

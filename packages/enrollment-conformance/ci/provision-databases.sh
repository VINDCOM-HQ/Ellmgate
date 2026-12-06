#!/usr/bin/env bash
set -euo pipefail

host="$1"
port="$2"
superuser="$3"
console_db="$4"

case "$console_db" in
  *test*) ;;
  *) echo "the console database name must contain 'test'" >&2; exit 1 ;;
esac

psql_as() {
  psql -h "$host" -p "$port" -U "$superuser" -v ON_ERROR_STOP=1 "$@"
}

psql_as -d postgres \
  -c "CREATE ROLE console LOGIN PASSWORD 'console' NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS" \
  -c "CREATE DATABASE ${console_db} OWNER console" \
  -c "CREATE ROLE gateway LOGIN PASSWORD 'gateway' NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS" \
  -c "CREATE DATABASE ellmgate_gateway_conformance_test OWNER gateway"
psql_as -d "$console_db" -c "CREATE EXTENSION IF NOT EXISTS vector"

#!/usr/bin/env bash
set -euo pipefail

DATABASE_URL="${GATEWAY_DATABASE_URL:-postgres://gateway:gateway@localhost:5432/ellmgate_gateway}"
HERE="$(cd "$(dirname "$0")/.." && pwd)"
ENT_MIG_DIR="$HERE/../../ee/gateway-enterprise/migrations"
if [[ ! -d "$ENT_MIG_DIR" ]]; then
  echo "no Enterprise migration set in this tree; nothing to repair"
  exit 0
fi
ENT_MIG="$(cd "$ENT_MIG_DIR" && pwd)"
CORE_MIG="$HERE/migrations"

migration_file() {
  local version="$1"
  local dir
  for dir in "$CORE_MIG" "$ENT_MIG"; do
    ls $(printf "%s/%04d_*.sql" "$dir" "$version") 2>/dev/null | head -1
  done | head -1
}

repair_version() {
  local version="$1"
  local file
  file=$(migration_file "$version")
  if [[ -z "$file" || ! -f "$file" ]]; then
    echo "no migration file for version $version" >&2
    return 1
  fi
  local checksum
  checksum=$(openssl dgst -sha384 -binary "$file" | xxd -p -c 256)
  psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -q -c \
    "UPDATE _sqlx_migrations SET checksum = decode('${checksum}', 'hex') WHERE version = ${version};"
  echo "repaired checksum for migration ${version} ($(basename "$file"))"
}

echo "==> Repairing sqlx migration checksums after role-provisioning split"
for version in 12 13 14 15; do
  applied=$(psql "$DATABASE_URL" -tAc "SELECT 1 FROM _sqlx_migrations WHERE version = ${version}" || true)
  if [[ "$applied" == "1" ]]; then
    repair_version "$version"
  fi
done

echo "Done. Re-run the gateway or: psql \"\$GATEWAY_DATABASE_URL\" -c 'SELECT version FROM _sqlx_migrations ORDER BY version'"

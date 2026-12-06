#!/usr/bin/env bash
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
PROJECT_NAME="${COMPOSE_PROJECT_NAME:-gwrs-lite}"
if [[ "$PROJECT_NAME" == "ellmgate" || "$PROJECT_NAME" == "gwci-lite" ]]; then
  PROJECT_NAME="gwrs-lite"
fi
GATEWAY_IMAGE="${GATEWAY_IMAGE:-localhost/vindcomofficial/ellmgate-gateway:latest}"
ITERATIONS="${SOAK_ITERATIONS:-50}"
GATEWAY_PORT="${GATEWAY_PORT:-18787}"
PG_PASS="${POSTGRES_PASSWORD:-gwrs-local-dummy-pg-password-32chars}"
ENC_KEY="${GATEWAY_ENCRYPTION_KEY:-0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef}"
GW_TO_CONSOLE_TOKEN="${GATEWAY_TO_CONSOLE_TOKEN:-gwrs-local-dummy-gateway-to-console-32c}"
CONSOLE_TO_GW_TOKEN="${CONSOLE_TO_GATEWAY_TOKEN:-gwrs-local-dummy-console-to-gateway-32c}"

export COMPOSE_PROJECT_NAME="$PROJECT_NAME"
export POSTGRES_PASSWORD="$PG_PASS"
export ENCRYPTION_KEY="$ENC_KEY"
export GATEWAY_TO_CONSOLE_TOKEN="$GW_TO_CONSOLE_TOKEN"
export CONSOLE_TO_GATEWAY_TOKEN="$CONSOLE_TO_GW_TOKEN"
export GATEWAY_URL="${GATEWAY_URL:-http://127.0.0.1:${GATEWAY_PORT}}"
export GATEWAY_ENCRYPTION_KEY="$ENC_KEY"

pg_container() {
  podman ps --format '{{.Names}}' | grep -E "^${PROJECT_NAME}[_-]postgres" | head -n1
}

redis_container() {
  podman ps --format '{{.Names}}' | grep -E "^${PROJECT_NAME}[_-]redis" | head -n1
}

network_name() {
  podman network ls --format '{{.Name}}' | grep -E "^${PROJECT_NAME}" | head -n1
}

cleanup() {
  podman rm -f "${PROJECT_NAME}-gateway" >/dev/null 2>&1 || true
  (cd "$ROOT" && COMPOSE_PROJECT_NAME="$PROJECT_NAME" podman-compose -f docker-compose.yml down -v >/dev/null 2>&1) || true
}
trap cleanup EXIT

echo "scenario_id=isolated_stack_release_soak"
echo "provider_mode=fake_local_dummy"
echo "production_soak=false"
echo "project=${PROJECT_NAME}"
echo "gateway_image_ref=local_tagged_only"

cd "$ROOT"
COMPOSE_PROJECT_NAME="$PROJECT_NAME" podman-compose -f docker-compose.yml up -d postgres redis >/dev/null

PG_CTR=""
for _ in $(seq 1 90); do
  PG_CTR="$(pg_container || true)"
  if [[ -n "$PG_CTR" ]] && podman exec "$PG_CTR" pg_isready -U postgres >/dev/null 2>&1; then
    break
  fi
  sleep 1
done
if [[ -z "$PG_CTR" ]]; then
  echo "safe_status_category=error"
  echo "limitation=postgres_container_not_found"
  exit 1
fi

REDIS_CTR="$(redis_container || true)"
NET="$(network_name || true)"
if [[ -z "$REDIS_CTR" || -z "$NET" ]]; then
  echo "safe_status_category=error"
  echo "limitation=redis_or_network_not_found"
  exit 1
fi

podman exec "$PG_CTR" \
  psql -U postgres -v ON_ERROR_STOP=1 \
  -c "DO \$\$ BEGIN IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'gateway') THEN CREATE ROLE gateway LOGIN PASSWORD '${PG_PASS}'; ELSE ALTER ROLE gateway WITH PASSWORD '${PG_PASS}'; END IF; END\$\$;" \
  >/dev/null

if ! podman exec "$PG_CTR" psql -U postgres -tAc "SELECT 1 FROM pg_database WHERE datname='ellmgate_gateway'" | grep -q 1; then
  podman exec "$PG_CTR" psql -U postgres -c "CREATE DATABASE ellmgate_gateway OWNER gateway;" >/dev/null
fi
podman exec "$PG_CTR" psql -U postgres -c "GRANT ALL PRIVILEGES ON DATABASE ellmgate_gateway TO gateway;" >/dev/null

podman rm -f "${PROJECT_NAME}-gateway" >/dev/null 2>&1 || true
podman run -d --name "${PROJECT_NAME}-gateway" \
  --network "$NET" \
  -p "127.0.0.1:${GATEWAY_PORT}:8787" \
  -e GATEWAY_BIND_ADDR=0.0.0.0:8787 \
  -e GATEWAY_DATABASE_URL="postgres://gateway:${PG_PASS}@${PG_CTR}:5432/ellmgate_gateway" \
  -e GATEWAY_REDIS_URL="redis://${REDIS_CTR}:6379/3" \
  -e GATEWAY_ADMIN_CONSOLE_URL="http://127.0.0.1:9" \
  -e GATEWAY_TO_CONSOLE_TOKEN="$GW_TO_CONSOLE_TOKEN" \
  -e CONSOLE_TO_GATEWAY_TOKEN="$CONSOLE_TO_GW_TOKEN" \
  -e GATEWAY_ENCRYPTION_KEY="$ENC_KEY" \
  -e GATEWAY_ALLOW_PLAINTEXT_CONSOLE_URL=true \
  -e GATEWAY_LOG_LEVEL=warn \
  "$GATEWAY_IMAGE" >/dev/null

ready=0
for _ in $(seq 1 90); do
  code=$(curl -s -o /dev/null -w "%{http_code}" "http://127.0.0.1:${GATEWAY_PORT}/health" || echo 000)
  if [[ "$code" == "200" ]]; then
    ready=1
    break
  fi
  sleep 1
done
if [[ "$ready" != "1" ]]; then
  echo "safe_status_category=error"
  echo "error_count=1"
  echo "limitation=gateway_health_not_ready_within_timeout"
  echo "log_lines_redacted=true"
  exit 1
fi

ok_health=0
ok_ready=0
err_health=0
err_ready=0
start_ns=$(date +%s%N)

for _ in $(seq 1 "$ITERATIONS"); do
  code_h=$(curl -s -o /dev/null -w "%{http_code}" "http://127.0.0.1:${GATEWAY_PORT}/health" || echo 000)
  if [[ "$code_h" == "200" ]]; then ok_health=$((ok_health + 1)); else err_health=$((err_health + 1)); fi
  code_r=$(curl -s -o /dev/null -w "%{http_code}" "http://127.0.0.1:${GATEWAY_PORT}/ready" || echo 000)
  if [[ "$code_r" == "200" ]]; then ok_ready=$((ok_ready + 1)); else err_ready=$((err_ready + 1)); fi
done

end_ns=$(date +%s%N)
duration_ms=$(awk -v s="$start_ns" -v e="$end_ns" 'BEGIN { printf "%.3f", (e - s) / 1000000 }')
requests=$((ITERATIONS * 2))
success=$((ok_health + ok_ready))
errors=$((err_health + err_ready))
rps=$(awk -v r="$requests" -v d="$duration_ms" 'BEGIN { if (d > 0) printf "%.1f", r / (d / 1000); else print 0 }')

echo "duration_ms=${duration_ms}"
echo "request_count=${requests}"
echo "success_count=${success}"
echo "error_count=${errors}"
echo "deny_count=0"
echo "failover_count=0"
echo "rps=${rps}"
echo "scenario=health success=${ok_health} errors=${err_health} iterations=${ITERATIONS}"
echo "scenario=ready success=${ok_ready} errors=${err_ready} iterations=${ITERATIONS}"
echo "limitation=level_2_isolated_local_stack_health_ready_only"
echo "limitation=chat_responses_embeddings_skipped"
echo "limitation=not_production_soak"
echo "limitation=not_full_compose_profile"
echo "cpu_memory=skipped_safe_reason_platform_metrics_not_wired"

if [[ "$errors" -ne 0 ]]; then
  echo "safe_status_category=error"
  exit 1
fi
echo "safe_status_category=ok"

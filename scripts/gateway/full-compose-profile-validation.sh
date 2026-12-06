#!/usr/bin/env bash
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
PROJECT_NAME="${COMPOSE_PROJECT_NAME:-gwfc-lite}"
if [[ "$PROJECT_NAME" == "ellmgate" || "$PROJECT_NAME" == "gwci-lite" || "$PROJECT_NAME" == "gwrs-lite" ]]; then
  PROJECT_NAME="gwfc-lite"
fi

export COMPOSE_PROJECT_NAME="$PROJECT_NAME"
export POSTGRES_PASSWORD="${POSTGRES_PASSWORD:-gwfc-local-dummy-pg-password-32chars}"
export ENCRYPTION_KEY="${ENCRYPTION_KEY:-0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef}"
export GATEWAY_TO_CONSOLE_TOKEN="${GATEWAY_TO_CONSOLE_TOKEN:-gwfc-local-dummy-gateway-to-console-32c}"
export CONSOLE_TO_GATEWAY_TOKEN="${CONSOLE_TO_GATEWAY_TOKEN:-gwfc-local-dummy-console-to-gateway-32c}"
export GATEWAY_URL="${GATEWAY_URL:-http://127.0.0.1:8787}"
export GATEWAY_ENCRYPTION_KEY="${GATEWAY_ENCRYPTION_KEY:-$ENCRYPTION_KEY}"
export DOCKER_IMAGE_ADMIN_CONSOLE="${DOCKER_IMAGE_ADMIN_CONSOLE:-localhost/vindcomofficial/ellmgate-admin-console}"
export DOCKER_IMAGE_GATEWAY="${DOCKER_IMAGE_GATEWAY:-localhost/vindcomofficial/ellmgate-gateway}"
export DOCKER_TAG="${DOCKER_TAG:-latest}"
export GATEWAY_ALLOW_PLAINTEXT_CONSOLE_URL="${GATEWAY_ALLOW_PLAINTEXT_CONSOLE_URL:-true}"
export ADMIN_CONSOLE_PORT="${ADMIN_CONSOLE_PORT:-13000}"
export GATEWAY_PORT="${GATEWAY_PORT:-18787}"
export POSTGRES_HOST_PORT="${POSTGRES_HOST_PORT:-15432}"
export REDIS_HOST_PORT="${REDIS_HOST_PORT:-16379}"
export SEARXNG_PORT="${SEARXNG_PORT:-18888}"
export SECURE_COOKIES="${SECURE_COOKIES:-false}"
export HOST_BRANDING_DIR="${HOST_BRANDING_DIR:-./branding}"
export HOST_TRUST_CERTS_DIR="${HOST_TRUST_CERTS_DIR:-./certs/trust}"
export HOST_COURIER_CERTS_DIR="${HOST_COURIER_CERTS_DIR:-./certs/courier}"
export HOST_REDIS_CERTS_DIR="${HOST_REDIS_CERTS_DIR:-./certs/redis}"

cleanup() {
  (cd "$ROOT" && COMPOSE_PROJECT_NAME="$PROJECT_NAME" podman-compose -f docker-compose.yml --profile gateway down -v >/dev/null 2>&1) || true
}
trap cleanup EXIT

echo "scenario_id=full_compose_profile_validation"
echo "provider_mode=fake_local_dummy"
echo "production_soak=false"
echo "project=${PROJECT_NAME}"
echo "admin_image_ref=local_tagged_only"
echo "gateway_image_ref=local_tagged_only"

cd "$ROOT"
mkdir -p branding certs
echo "step=compose_config"
COMPOSE_PROJECT_NAME="$PROJECT_NAME" \
  podman-compose -f docker-compose.yml --profile gateway config >/tmp/gwfc-compose-config.yml
echo "compose_config=passed"

echo "step=compose_up_profile_gateway"
COMPOSE_PROJECT_NAME="$PROJECT_NAME" \
  podman-compose -f docker-compose.yml --profile gateway up -d postgres redis searxng admin-console gateway >/tmp/gwfc-up.log 2>&1 || {
  echo "compose_up=failed"
  echo "limitation=compose_up_failed"
  echo "safe_error_category=compose_up"
  if grep -q 'short-name resolution' /tmp/gwfc-up.log 2>/dev/null; then
    echo "limitation=podman_short_name_resolution"
  fi
  if grep -q 'statfs' /tmp/gwfc-up.log 2>/dev/null; then
    echo "limitation=host_bind_mount_missing"
  fi
  echo "safe_status_category=error"
  exit 1
}
echo "compose_up=passed"

pg_ctr() { podman ps --format '{{.Names}}' | grep -E "^${PROJECT_NAME}[_-]postgres" | head -n1; }
admin_ctr() { podman ps --format '{{.Names}}' | grep -E "^${PROJECT_NAME}[_-]admin" | head -n1; }
gw_ctr() { podman ps --format '{{.Names}}' | grep -E "^${PROJECT_NAME}[_-]gateway" | head -n1; }

for _ in $(seq 1 90); do
  PG="$(pg_ctr || true)"
  if [[ -n "$PG" ]] && podman exec "$PG" pg_isready -U postgres >/dev/null 2>&1; then
    break
  fi
  sleep 1
done

echo "step=role_provision"
PG="$(pg_ctr)"
podman exec "$PG" psql -U postgres -v ON_ERROR_STOP=1 \
  -c "DO \$\$ BEGIN IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'gateway') THEN CREATE ROLE gateway LOGIN PASSWORD '${POSTGRES_PASSWORD}'; ELSE ALTER ROLE gateway WITH PASSWORD '${POSTGRES_PASSWORD}'; END IF; END\$\$;" \
  >/dev/null
if ! podman exec "$PG" psql -U postgres -tAc "SELECT 1 FROM pg_database WHERE datname='ellmgate_gateway'" | grep -q 1; then
  podman exec "$PG" psql -U postgres -c "CREATE DATABASE ellmgate_gateway OWNER gateway;" >/dev/null
fi
echo "role_provision=passed"

admin_ok=0
gw_health=0
gw_ready=0
searxng_ok=0
for _ in $(seq 1 120); do
  code_a=$(curl -s -o /dev/null -w "%{http_code}" "http://127.0.0.1:${ADMIN_CONSOLE_PORT}/health" || echo 000)
  code_h=$(curl -s -o /dev/null -w "%{http_code}" "http://127.0.0.1:${GATEWAY_PORT}/health" || echo 000)
  code_r=$(curl -s -o /dev/null -w "%{http_code}" "http://127.0.0.1:${GATEWAY_PORT}/ready" || echo 000)
  code_s=$(curl -s -o /dev/null -w "%{http_code}" "http://127.0.0.1:${SEARXNG_PORT}/healthz" || echo 000)
  [[ "$code_a" == "200" ]] && admin_ok=1
  [[ "$code_s" == "200" ]] && searxng_ok=1
  [[ "$code_h" == "200" ]] && gw_health=1
  [[ "$code_r" == "200" ]] && gw_ready=1
  if [[ "$admin_ok" == "1" && "$gw_health" == "1" && "$gw_ready" == "1" && "$searxng_ok" == "1" ]]; then
    break
  fi
  sleep 2
done

echo "health_admin=${admin_ok}"
echo "health_gateway_health=${gw_health}"
echo "health_gateway_ready=${gw_ready}"
echo "health_searxng=${searxng_ok}"
echo "services_observed=postgres,redis,searxng,admin-console,gateway"
if [[ -n "${SEARXNG_SECRET:-}" ]]; then
  echo "searxng_secret_source=operator"
else
  echo "searxng_secret_source=generated_in_cache_volume"
fi

ITERATIONS="${SOAK_ITERATIONS:-30}"
ok=0
err=0
start_ns=$(date +%s%N)
for _ in $(seq 1 "$ITERATIONS"); do
  for path in \
    "http://127.0.0.1:${ADMIN_CONSOLE_PORT}/health" \
    "http://127.0.0.1:${GATEWAY_PORT}/health" \
    "http://127.0.0.1:${GATEWAY_PORT}/ready"; do
    code=$(curl -s -o /dev/null -w "%{http_code}" "$path" || echo 000)
    if [[ "$code" == "200" ]]; then ok=$((ok + 1)); else err=$((err + 1)); fi
  done
done
end_ns=$(date +%s%N)
duration_ms=$(awk -v s="$start_ns" -v e="$end_ns" 'BEGIN { printf "%.3f", (e - s) / 1000000 }')
requests=$((ITERATIONS * 3))
rps=$(awk -v r="$requests" -v d="$duration_ms" 'BEGIN { if (d > 0) printf "%.1f", r / (d / 1000); else print 0 }')

echo "level3_smoke_duration_ms=${duration_ms}"
echo "level3_smoke_request_count=${requests}"
echo "level3_smoke_success_count=${ok}"
echo "level3_smoke_error_count=${err}"
echo "level3_smoke_rps=${rps}"
echo "limitation=level3_health_ready_smoke_only"
echo "limitation=chat_responses_embeddings_skipped"
echo "limitation=not_production_soak"
echo "cpu_memory=skipped_safe_reason_platform_metrics_not_wired"

if [[ "$admin_ok" != "1" || "$gw_health" != "1" || "$gw_ready" != "1" || "$searxng_ok" != "1" || "$err" -ne 0 ]]; then
  echo "safe_status_category=error"
  echo "ADMIN_CTR=$(admin_ctr || true)"
  echo "GW_CTR=$(gw_ctr || true)"
  exit 1
fi
echo "safe_status_category=ok"
echo "full_compose_profile_start=passed"
echo "level3_health_smoke=passed"

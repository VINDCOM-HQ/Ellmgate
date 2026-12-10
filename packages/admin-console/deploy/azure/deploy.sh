#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"

ENV_NAME="prod"
REGION="australiaeast"
RESOURCE_GROUP=""
ENV_FILE="${SCRIPT_DIR}/../../.env"

while [[ $# -gt 0 ]]; do
  case $1 in
    --env)       ENV_NAME="$2";       shift 2 ;;
    --region)    REGION="$2";         shift 2 ;;
    --rg)        RESOURCE_GROUP="$2"; shift 2 ;;
    --env-file)  ENV_FILE="$2";       shift 2 ;;
    -h|--help)
      echo "Usage: $0 [--env <name>] [--region <azure-region>] [--rg <resource-group>] [--env-file <path>]"
      exit 0
      ;;
    *) echo "Unknown option: $1" >&2; exit 1 ;;
  esac
done

RESOURCE_GROUP="${RESOURCE_GROUP:-vindcom-${ENV_NAME}-rg}"

if [[ -f "${ENV_FILE}" ]]; then
  echo "Loading environment from ${ENV_FILE}"
  set -a
  source "${ENV_FILE}"
  set +a
else
  echo "Warning: ${ENV_FILE} not found. Using environment variables."
fi

REQUIRED_VARS=(
  SSO_PROVIDER
  SSO_CLIENT_ID
  SSO_CLIENT_SECRET
  ENCRYPTION_KEY
  POSTGRES_PASSWORD
)

for var in "${REQUIRED_VARS[@]}"; do
  if [[ -z "${!var:-}" ]]; then
    echo "Error: ${var} is required but not set" >&2
    exit 1
  fi
done

DOCKER_IMAGE="${DOCKER_IMAGE:-vindcomofficial/ellmgate-admin-console-community}:${DOCKER_TAG:-latest}"

echo "Creating resource group: ${RESOURCE_GROUP} in ${REGION}"
az group create \
  --name "${RESOURCE_GROUP}" \
  --location "${REGION}" \
  --output none

echo "Deploying admin console infrastructure..."
az deployment group create \
  --resource-group "${RESOURCE_GROUP}" \
  --template-file "${SCRIPT_DIR}/main.bicep" \
  --parameters \
    envName="${ENV_NAME}" \
    location="${REGION}" \
    dockerImage="${DOCKER_IMAGE}" \
    ssoProvider="${SSO_PROVIDER}" \
    ssoClientId="${SSO_CLIENT_ID}" \
    ssoClientSecret="${SSO_CLIENT_SECRET}" \
    ssoTenantId="${SSO_TENANT_ID:-}" \
    ssoDomain="${SSO_DOMAIN:-}" \
    ssoDiscoveryUrl="${SSO_DISCOVERY_URL:-}" \
    encryptionKey="${ENCRYPTION_KEY}" \
    postgresPassword="${POSTGRES_PASSWORD}" \
    adminConsoleUrl="${ADMIN_CONSOLE_URL:-}" \
    appName="${APP_NAME:-Ellmgate Admin Console}" \
  --output table

echo ""
echo "Deployment complete. Fetching outputs..."
OUTPUTS=$(az deployment group show \
  --resource-group "${RESOURCE_GROUP}" \
  --name main \
  --query properties.outputs \
  --output json 2>/dev/null || echo "{}")

APP_URL=$(echo "${OUTPUTS}" | grep -o '"appUrl"[^}]*' | grep -o '"value":"[^"]*"' | cut -d'"' -f4 2>/dev/null || echo "pending")
PG_HOST=$(echo "${OUTPUTS}" | grep -o '"postgresHost"[^}]*' | grep -o '"value":"[^"]*"' | cut -d'"' -f4 2>/dev/null || echo "pending")
REDIS_HOST=$(echo "${OUTPUTS}" | grep -o '"redisHost"[^}]*' | grep -o '"value":"[^"]*"' | cut -d'"' -f4 2>/dev/null || echo "pending")

echo ""
echo "=== Deployment Summary ==="
echo "  Environment:  ${ENV_NAME}"
echo "  Region:       ${REGION}"
echo "  App URL:      ${APP_URL}"
echo "  PostgreSQL:   ${PG_HOST}"
echo "  Redis:        ${REDIS_HOST}"
echo ""
echo "Next steps:"
echo "  1. Update your Entra ID app registration redirect URI to: ${APP_URL}/auth/callback"
echo "  2. Enrol devices from the console Downloads page (Desktop app or VS Code extension)"
echo "  3. Point clients at the admin console: ${APP_URL}"

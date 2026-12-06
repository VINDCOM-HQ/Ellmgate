#!/usr/bin/env bash
set -euo pipefail

SESSION_ID="${1:-${SESSION_ID:-}}"
GATEWAY_URL="${GATEWAY_URL:-http://127.0.0.1:8080}"
GATEWAY_TOKEN="${GATEWAY_TOKEN:-}"
GW_DATABASE_URL="${GW_DATABASE_URL:-${GATEWAY_DATABASE_URL:-}}"

if [[ -z "$SESSION_ID" ]]; then
  echo "Usage: $0 <session-uuid>"
  echo "   or: SESSION_ID=<session-uuid> $0"
  echo ""
  echo "Optional env:"
  echo "  GATEWAY_URL          (default: http://127.0.0.1:8080)"
  echo "  GATEWAY_TOKEN        Bearer token for GET /api/v1/sessions/.../messages"
  echo "  GW_DATABASE_URL      Gateway Postgres (or GATEWAY_DATABASE_URL)"
  echo ""
  echo "Example:"
  echo "  GW_DATABASE_URL=postgresql://admin_console:postgres@localhost:5432/ellmgate_gateway \\"
  echo "  $0 4372103c-1857-4161-afa2-3eb875cba2dc"
  exit 1
fi

echo "=== Gateway messages for session $SESSION_ID ==="
if [[ -n "$GATEWAY_TOKEN" ]]; then
  curl -sf -H "Authorization: Bearer $GATEWAY_TOKEN" \
    "$GATEWAY_URL/api/v1/sessions/$SESSION_ID/messages" | head -c 2000
  echo
fi

if [[ -n "$GW_DATABASE_URL" ]]; then
  echo "=== Gateway DB: chat_messages ==="
  psql "$GW_DATABASE_URL" -c \
    "SELECT id, role, created_at FROM chat_messages WHERE session_id = '$SESSION_ID' ORDER BY created_at;"
  echo "=== Gateway DB: chat_message_tool_events ==="
  psql "$GW_DATABASE_URL" -c \
    "SELECT id, tool_name, subagent_type, status, created_at FROM chat_message_tool_events WHERE session_id = '$SESSION_ID' ORDER BY created_at;"
fi


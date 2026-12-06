ALTER TABLE "mcp_server" DROP CONSTRAINT IF EXISTS "mcp_server_credential_mode_check";
--> statement-breakpoint

ALTER TABLE "mcp_server" DROP CONSTRAINT IF EXISTS "mcp_server_previous_credential_mode_check";
--> statement-breakpoint

ALTER TABLE "mcp_server" DROP CONSTRAINT IF EXISTS "mcp_server_approval_state_check";
--> statement-breakpoint

ALTER TABLE "mcp_server" DROP CONSTRAINT IF EXISTS "mcp_server_health_status_check";
--> statement-breakpoint

ALTER TABLE "mcp_server" DROP CONSTRAINT IF EXISTS "mcp_server_annotation_trust_check";
--> statement-breakpoint

ALTER TABLE "mcp_server" DROP CONSTRAINT IF EXISTS "mcp_server_timeout_check";
--> statement-breakpoint

ALTER TABLE "mcp_server" DROP CONSTRAINT IF EXISTS "mcp_server_credential_mode_changed_by_fk";
--> statement-breakpoint

ALTER TABLE "mcp_server" DROP CONSTRAINT IF EXISTS "mcp_server_approved_by_fk";
--> statement-breakpoint

ALTER TABLE "mcp_server" DROP CONSTRAINT IF EXISTS "mcp_server_tenant_id_uniq";
--> statement-breakpoint

DROP INDEX IF EXISTS "mcp_server_tenant_mode_idx";
--> statement-breakpoint

DROP INDEX IF EXISTS "mcp_server_tenant_approval_idx";
--> statement-breakpoint

DROP INDEX IF EXISTS "mcp_server_oauth_client_idx";
--> statement-breakpoint

ALTER TABLE "mcp_server"
  DROP COLUMN IF EXISTS "slug",
  DROP COLUMN IF EXISTS "original_name",
  DROP COLUMN IF EXISTS "original_type",
  DROP COLUMN IF EXISTS "archived_reason",
  DROP COLUMN IF EXISTS "credential_mode",
  DROP COLUMN IF EXISTS "previous_credential_mode",
  DROP COLUMN IF EXISTS "credential_mode_changed_at",
  DROP COLUMN IF EXISTS "credential_mode_changed_by",
  DROP COLUMN IF EXISTS "oauth_client_id",
  DROP COLUMN IF EXISTS "resource_indicator",
  DROP COLUMN IF EXISTS "resource_indicator_source",
  DROP COLUMN IF EXISTS "requested_scopes",
  DROP COLUMN IF EXISTS "legacy_discovery_enabled",
  DROP COLUMN IF EXISTS "allow_dcr",
  DROP COLUMN IF EXISTS "approval_state",
  DROP COLUMN IF EXISTS "approved_by",
  DROP COLUMN IF EXISTS "approved_by_email",
  DROP COLUMN IF EXISTS "approved_at",
  DROP COLUMN IF EXISTS "suspended_reason",
  DROP COLUMN IF EXISTS "health_status",
  DROP COLUMN IF EXISTS "health_error_code",
  DROP COLUMN IF EXISTS "health_checked_at",
  DROP COLUMN IF EXISTS "health_latency_ms",
  DROP COLUMN IF EXISTS "health_consecutive_failures",
  DROP COLUMN IF EXISTS "connect_timeout_ms",
  DROP COLUMN IF EXISTS "tool_call_timeout_ms",
  DROP COLUMN IF EXISTS "annotation_trust",
  DROP COLUMN IF EXISTS "capture_payloads",
  DROP COLUMN IF EXISTS "user_token_max_cache_ms_override";
--> statement-breakpoint

DELETE FROM "__migrations" WHERE "name" = '0158_mcp_server_control_plane';

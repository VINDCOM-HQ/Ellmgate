CREATE TABLE IF NOT EXISTS "mcp_server_discovery" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "tenant_id" uuid NOT NULL REFERENCES "tenant"("id") ON DELETE CASCADE,
  "mcp_server_id" uuid NOT NULL,
  "protocol_version" varchar(32) NOT NULL DEFAULT '2025-11-25',
  "server_name" varchar(255),
  "server_version" varchar(64),
  "server_title" varchar(255),
  "server_instructions" text,
  "capability_flags" jsonb NOT NULL DEFAULT '{}'::jsonb,
  "discovery_status" text NOT NULL DEFAULT 'pending',
  "discovery_credential_mode" varchar(32) NOT NULL DEFAULT 'none',
  "observed_by_user_id" uuid REFERENCES "user"("id") ON DELETE SET NULL,
  "catalogue_hash" varchar(64),
  "catalogue_version" integer NOT NULL DEFAULT 0,
  "tool_count" integer NOT NULL DEFAULT 0,
  "approved_tool_count" integer NOT NULL DEFAULT 0,
  "blocked_tool_count" integer NOT NULL DEFAULT 0,
  "pending_tool_count" integer NOT NULL DEFAULT 0,
  "drifted_tool_count" integer NOT NULL DEFAULT 0,
  "last_synced_at" timestamptz,
  "last_attempted_at" timestamptz,
  "sync_error" varchar(512),
  "created_at" timestamptz NOT NULL DEFAULT now(),
  "updated_at" timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT "mcp_server_discovery_server_fk" FOREIGN KEY ("tenant_id", "mcp_server_id")
    REFERENCES "mcp_server"("tenant_id", "id") ON DELETE CASCADE,
  CONSTRAINT "mcp_server_discovery_status_check" CHECK (
    "discovery_status" IN ('pending', 'synced', 'error', 'awaiting_credential')
  ),
  CONSTRAINT "mcp_server_discovery_counts_check" CHECK (
    "tool_count" >= 0
    AND "approved_tool_count" >= 0
    AND "blocked_tool_count" >= 0
    AND "pending_tool_count" >= 0
    AND "drifted_tool_count" >= 0
  )
);
--> statement-breakpoint

CREATE UNIQUE INDEX IF NOT EXISTS "mcp_server_discovery_server_uniq"
  ON "mcp_server_discovery" ("tenant_id", "mcp_server_id");
--> statement-breakpoint

CREATE INDEX IF NOT EXISTS "mcp_server_discovery_status_idx"
  ON "mcp_server_discovery" ("tenant_id", "discovery_status");

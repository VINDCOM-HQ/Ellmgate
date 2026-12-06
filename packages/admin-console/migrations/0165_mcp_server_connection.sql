CREATE TABLE IF NOT EXISTS "mcp_server_connection" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "tenant_id" uuid NOT NULL REFERENCES "tenant"("id") ON DELETE CASCADE,
  "mcp_server_id" uuid NOT NULL,
  "user_id" uuid NOT NULL REFERENCES "user"("id") ON DELETE CASCADE,
  "plane" varchar(16) NOT NULL,
  "instance_id" varchar(64) NOT NULL,
  "workspace_label" varchar(128),
  "health_status" text NOT NULL DEFAULT 'connected',
  "tool_call_count" integer NOT NULL DEFAULT 0,
  "connected_at" timestamptz NOT NULL DEFAULT now(),
  "last_seen_at" timestamptz NOT NULL DEFAULT now(),
  "disconnect_requested_at" timestamptz,
  "disconnect_reason" varchar(64),
  "disconnected_at" timestamptz,
  "created_at" timestamptz NOT NULL DEFAULT now(),
  "updated_at" timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT "mcp_server_connection_server_fk" FOREIGN KEY ("tenant_id", "mcp_server_id")
    REFERENCES "mcp_server"("tenant_id", "id") ON DELETE CASCADE,
  CONSTRAINT "mcp_server_connection_plane_check" CHECK (
    "plane" IN ('engine', 'gateway')
  ),
  CONSTRAINT "mcp_server_connection_health_status_check" CHECK (
    "health_status" IN (
      'unknown', 'connecting', 'connected', 'disabled',
      'needs_auth', 'needs_client_registration', 'credential_error', 'failed'
    )
  )
);
--> statement-breakpoint

CREATE UNIQUE INDEX IF NOT EXISTS "mcp_server_connection_instance_uniq"
  ON "mcp_server_connection" ("tenant_id", "mcp_server_id", "user_id", "instance_id");
--> statement-breakpoint

CREATE INDEX IF NOT EXISTS "mcp_server_connection_live_idx"
  ON "mcp_server_connection" ("tenant_id", "mcp_server_id") WHERE "disconnected_at" IS NULL;
--> statement-breakpoint

CREATE INDEX IF NOT EXISTS "mcp_server_connection_sweep_idx" ON "mcp_server_connection" ("last_seen_at");
--> statement-breakpoint

CREATE INDEX IF NOT EXISTS "mcp_server_connection_user_idx" ON "mcp_server_connection" ("tenant_id", "user_id");

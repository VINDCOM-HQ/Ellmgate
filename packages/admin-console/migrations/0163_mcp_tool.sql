CREATE TABLE IF NOT EXISTS "mcp_tool" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "tenant_id" uuid NOT NULL REFERENCES "tenant"("id") ON DELETE CASCADE,
  "mcp_server_id" uuid NOT NULL,
  "capability_type" text NOT NULL DEFAULT 'tool',
  "tool_name" varchar(128) NOT NULL,
  "wire_name" varchar(200) NOT NULL,
  "title" varchar(255),
  "description_raw" text,
  "description_sanitised" text,
  "input_schema" jsonb NOT NULL DEFAULT '{}'::jsonb,
  "output_schema" jsonb,
  "read_only_hint" boolean,
  "destructive_hint" boolean,
  "idempotent_hint" boolean,
  "open_world_hint" boolean,
  "requires_user_interaction" boolean NOT NULL DEFAULT false,
  "annotations_raw" jsonb NOT NULL DEFAULT '{}'::jsonb,
  "severity_override" text,
  "definition_hash" varchar(64) NOT NULL,
  "description_hash" varchar(64) NOT NULL,
  "approved_definition_hash" varchar(64),
  "previous_definition_hash" varchar(64),
  "drift_detected_at" timestamptz,
  "drift_kind" varchar(32),
  "shadowing_suspected" boolean NOT NULL DEFAULT false,
  "approval_state" text NOT NULL DEFAULT 'pending',
  "approved_by" uuid REFERENCES "user"("id") ON DELETE SET NULL,
  "approved_at" timestamptz,
  "first_seen_at" timestamptz NOT NULL DEFAULT now(),
  "last_seen_at" timestamptz NOT NULL DEFAULT now(),
  "removed_at" timestamptz,
  "first_seen_catalogue_version" integer NOT NULL DEFAULT 0,
  "discovery_source" varchar(32) NOT NULL DEFAULT 'admin_probe',
  "created_at" timestamptz NOT NULL DEFAULT now(),
  "updated_at" timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT "mcp_tool_tenant_id_uniq" UNIQUE ("tenant_id", "id"),
  CONSTRAINT "mcp_tool_server_fk" FOREIGN KEY ("tenant_id", "mcp_server_id")
    REFERENCES "mcp_server"("tenant_id", "id") ON DELETE CASCADE,
  CONSTRAINT "mcp_tool_capability_type_check" CHECK (
    "capability_type" IN ('tool', 'prompt', 'resource', 'resource_template')
  ),
  CONSTRAINT "mcp_tool_approval_state_check" CHECK (
    "approval_state" IN ('pending', 'approved', 'blocked', 'drifted', 'pending_description_review', 'withdrawn')
  ),
  CONSTRAINT "mcp_tool_severity_override_check" CHECK (
    "severity_override" IS NULL OR "severity_override" IN ('read', 'unknown', 'destructive', 'forced')
  ),
  CONSTRAINT "mcp_tool_name_charset_check" CHECK (
    "tool_name" ~ '^[A-Za-z0-9_.:-]{1,96}$'
  ),
  CONSTRAINT "mcp_tool_wire_lower_check" CHECK (
    "wire_name" = lower("wire_name")
  ),
  CONSTRAINT "mcp_tool_wire_shape_check" CHECK (
    "wire_name" ~ '^[a-z0-9][a-z0-9-]*__[a-z0-9][a-z0-9_.:-]*$'
  ),
  CONSTRAINT "mcp_tool_definition_hash_check" CHECK (
    "definition_hash" ~ '^[a-f0-9]{64}$' AND "description_hash" ~ '^[a-f0-9]{64}$'
  )
);
--> statement-breakpoint

CREATE UNIQUE INDEX IF NOT EXISTS "mcp_tool_server_name_uniq"
  ON "mcp_tool" ("tenant_id", "mcp_server_id", "capability_type", "tool_name");
--> statement-breakpoint

CREATE UNIQUE INDEX IF NOT EXISTS "mcp_tool_tenant_wire_lower_uniq"
  ON "mcp_tool" ("tenant_id", lower("wire_name"));
--> statement-breakpoint

CREATE INDEX IF NOT EXISTS "mcp_tool_live_idx"
  ON "mcp_tool" ("tenant_id", "mcp_server_id") WHERE "removed_at" IS NULL;
--> statement-breakpoint

CREATE INDEX IF NOT EXISTS "mcp_tool_drift_idx"
  ON "mcp_tool" ("tenant_id", "drift_detected_at") WHERE "drift_detected_at" IS NOT NULL;
--> statement-breakpoint

CREATE INDEX IF NOT EXISTS "mcp_tool_approval_idx"
  ON "mcp_tool" ("tenant_id", "mcp_server_id", "approval_state");
--> statement-breakpoint

DO $mig$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_trigger t
    JOIN pg_class c ON c.oid = t.tgrelid
    JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = 'public'
      AND c.relname = 'mcp_tool'
      AND t.tgname = 'mcp_tool_bump_tenant_policy_revision'
      AND NOT t.tgisinternal
  ) THEN
    CREATE TRIGGER "mcp_tool_bump_tenant_policy_revision"
      AFTER UPDATE OF "approval_state" ON "mcp_tool"
      FOR EACH ROW
      WHEN (OLD.approval_state IS DISTINCT FROM NEW.approval_state)
      EXECUTE FUNCTION "ellmgate_bump_tenant_policy_revision"();
  END IF;
END $mig$;

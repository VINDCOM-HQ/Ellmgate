CREATE TABLE IF NOT EXISTS "mcp_server_grant" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "tenant_id" uuid NOT NULL REFERENCES "tenant"("id") ON DELETE CASCADE,
  "mcp_server_id" uuid NOT NULL,
  "principal_type" text NOT NULL,
  "principal_user_id" uuid REFERENCES "user"("id") ON DELETE CASCADE,
  "principal_role_id" uuid REFERENCES "role"("id") ON DELETE CASCADE,
  "principal_department_id" uuid REFERENCES "department"("id") ON DELETE CASCADE,
  "principal_agent_persona_id" uuid REFERENCES "agent_persona"("id") ON DELETE CASCADE,
  "principal_integration_access_key_id" uuid REFERENCES "integration_access_key"("id") ON DELETE CASCADE,
  "effect" text NOT NULL,
  "pinned_catalogue_hash" varchar(64) NOT NULL,
  "pinned_catalogue_version" integer NOT NULL,
  "enabled" boolean NOT NULL DEFAULT true,
  "policy_version" text NOT NULL DEFAULT 'mcp-grant-v1',
  "reason" varchar(512),
  "created_by" uuid REFERENCES "user"("id") ON DELETE SET NULL,
  "created_by_email" varchar(320),
  "created_at" timestamptz NOT NULL DEFAULT now(),
  "updated_at" timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT "mcp_server_grant_server_fk" FOREIGN KEY ("tenant_id", "mcp_server_id")
    REFERENCES "mcp_server"("tenant_id", "id") ON DELETE CASCADE,
  CONSTRAINT "mcp_server_grant_effect_check" CHECK ("effect" IN ('allow', 'deny')),
  CONSTRAINT "mcp_server_grant_deny_always_enabled_check" CHECK (
    "effect" = 'allow' OR "enabled" = true
  ),
  CONSTRAINT "mcp_server_grant_principal_count_check" CHECK (
    (CASE WHEN "principal_user_id"                   IS NOT NULL THEN 1 ELSE 0 END
   + CASE WHEN "principal_role_id"                   IS NOT NULL THEN 1 ELSE 0 END
   + CASE WHEN "principal_department_id"             IS NOT NULL THEN 1 ELSE 0 END
   + CASE WHEN "principal_agent_persona_id"          IS NOT NULL THEN 1 ELSE 0 END
   + CASE WHEN "principal_integration_access_key_id" IS NOT NULL THEN 1 ELSE 0 END)
    = (CASE WHEN "principal_type" = 'tenant_default' THEN 0 ELSE 1 END)
  ),
  CONSTRAINT "mcp_server_grant_principal_type_check" CHECK (
       ("principal_type" = 'user'                   AND "principal_user_id" IS NOT NULL)
    OR ("principal_type" = 'role'                   AND "principal_role_id" IS NOT NULL)
    OR ("principal_type" = 'department'             AND "principal_department_id" IS NOT NULL)
    OR ("principal_type" = 'agent_persona'          AND "principal_agent_persona_id" IS NOT NULL)
    OR ("principal_type" = 'integration_access_key' AND "principal_integration_access_key_id" IS NOT NULL)
    OR  "principal_type" = 'tenant_default'
  ),
  CONSTRAINT "mcp_server_grant_pin_check" CHECK (
    "pinned_catalogue_hash" ~ '^[a-f0-9]{64}$' AND "pinned_catalogue_version" >= 0
  )
);
--> statement-breakpoint

CREATE UNIQUE INDEX IF NOT EXISTS "mcp_server_grant_scope_uniq"
  ON "mcp_server_grant" (
    "tenant_id",
    "mcp_server_id",
    "principal_type",
    coalesce(
      "principal_user_id"::text,
      "principal_role_id"::text,
      "principal_department_id"::text,
      "principal_agent_persona_id"::text,
      "principal_integration_access_key_id"::text,
      '-'
    )
  );
--> statement-breakpoint

CREATE INDEX IF NOT EXISTS "mcp_server_grant_user_idx" ON "mcp_server_grant" ("tenant_id", "principal_user_id");
--> statement-breakpoint

CREATE INDEX IF NOT EXISTS "mcp_server_grant_role_idx" ON "mcp_server_grant" ("tenant_id", "principal_role_id");
--> statement-breakpoint

CREATE INDEX IF NOT EXISTS "mcp_server_grant_dept_idx" ON "mcp_server_grant" ("tenant_id", "principal_department_id");
--> statement-breakpoint

CREATE INDEX IF NOT EXISTS "mcp_server_grant_persona_idx"
  ON "mcp_server_grant" ("tenant_id", "principal_agent_persona_id");
--> statement-breakpoint

CREATE INDEX IF NOT EXISTS "mcp_server_grant_key_idx"
  ON "mcp_server_grant" ("tenant_id", "principal_integration_access_key_id");
--> statement-breakpoint

CREATE INDEX IF NOT EXISTS "mcp_server_grant_server_idx"
  ON "mcp_server_grant" ("tenant_id", "mcp_server_id", "effect");
--> statement-breakpoint

CREATE TABLE IF NOT EXISTS "mcp_tool_grant" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "tenant_id" uuid NOT NULL REFERENCES "tenant"("id") ON DELETE CASCADE,
  "mcp_tool_id" uuid NOT NULL,
  "principal_type" text NOT NULL,
  "principal_user_id" uuid REFERENCES "user"("id") ON DELETE CASCADE,
  "principal_role_id" uuid REFERENCES "role"("id") ON DELETE CASCADE,
  "principal_department_id" uuid REFERENCES "department"("id") ON DELETE CASCADE,
  "principal_agent_persona_id" uuid REFERENCES "agent_persona"("id") ON DELETE CASCADE,
  "principal_integration_access_key_id" uuid REFERENCES "integration_access_key"("id") ON DELETE CASCADE,
  "effect" text NOT NULL,
  "enabled" boolean NOT NULL DEFAULT true,
  "policy_version" text NOT NULL DEFAULT 'mcp-grant-v1',
  "reason" varchar(512),
  "created_by" uuid REFERENCES "user"("id") ON DELETE SET NULL,
  "created_by_email" varchar(320),
  "created_at" timestamptz NOT NULL DEFAULT now(),
  "updated_at" timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT "mcp_tool_grant_tool_fk" FOREIGN KEY ("tenant_id", "mcp_tool_id")
    REFERENCES "mcp_tool"("tenant_id", "id") ON DELETE CASCADE,
  CONSTRAINT "mcp_tool_grant_effect_check" CHECK ("effect" IN ('allow', 'deny')),
  CONSTRAINT "mcp_tool_grant_deny_always_enabled_check" CHECK (
    "effect" = 'allow' OR "enabled" = true
  ),
  CONSTRAINT "mcp_tool_grant_principal_count_check" CHECK (
    (CASE WHEN "principal_user_id"                   IS NOT NULL THEN 1 ELSE 0 END
   + CASE WHEN "principal_role_id"                   IS NOT NULL THEN 1 ELSE 0 END
   + CASE WHEN "principal_department_id"             IS NOT NULL THEN 1 ELSE 0 END
   + CASE WHEN "principal_agent_persona_id"          IS NOT NULL THEN 1 ELSE 0 END
   + CASE WHEN "principal_integration_access_key_id" IS NOT NULL THEN 1 ELSE 0 END)
    = (CASE WHEN "principal_type" = 'tenant_default' THEN 0 ELSE 1 END)
  ),
  CONSTRAINT "mcp_tool_grant_principal_type_check" CHECK (
       ("principal_type" = 'user'                   AND "principal_user_id" IS NOT NULL)
    OR ("principal_type" = 'role'                   AND "principal_role_id" IS NOT NULL)
    OR ("principal_type" = 'department'             AND "principal_department_id" IS NOT NULL)
    OR ("principal_type" = 'agent_persona'          AND "principal_agent_persona_id" IS NOT NULL)
    OR ("principal_type" = 'integration_access_key' AND "principal_integration_access_key_id" IS NOT NULL)
    OR  "principal_type" = 'tenant_default'
  )
);
--> statement-breakpoint

CREATE UNIQUE INDEX IF NOT EXISTS "mcp_tool_grant_scope_uniq"
  ON "mcp_tool_grant" (
    "tenant_id",
    "mcp_tool_id",
    "principal_type",
    coalesce(
      "principal_user_id"::text,
      "principal_role_id"::text,
      "principal_department_id"::text,
      "principal_agent_persona_id"::text,
      "principal_integration_access_key_id"::text,
      '-'
    )
  );
--> statement-breakpoint

CREATE INDEX IF NOT EXISTS "mcp_tool_grant_user_idx" ON "mcp_tool_grant" ("tenant_id", "principal_user_id");
--> statement-breakpoint

CREATE INDEX IF NOT EXISTS "mcp_tool_grant_role_idx" ON "mcp_tool_grant" ("tenant_id", "principal_role_id");
--> statement-breakpoint

CREATE INDEX IF NOT EXISTS "mcp_tool_grant_dept_idx" ON "mcp_tool_grant" ("tenant_id", "principal_department_id");
--> statement-breakpoint

CREATE INDEX IF NOT EXISTS "mcp_tool_grant_persona_idx"
  ON "mcp_tool_grant" ("tenant_id", "principal_agent_persona_id");
--> statement-breakpoint

CREATE INDEX IF NOT EXISTS "mcp_tool_grant_key_idx"
  ON "mcp_tool_grant" ("tenant_id", "principal_integration_access_key_id");
--> statement-breakpoint

CREATE INDEX IF NOT EXISTS "mcp_tool_grant_tool_idx" ON "mcp_tool_grant" ("tenant_id", "mcp_tool_id", "effect");
--> statement-breakpoint

DO $mig$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_trigger t
    JOIN pg_class c ON c.oid = t.tgrelid
    JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = 'public'
      AND c.relname = 'mcp_server_grant'
      AND t.tgname = 'mcp_server_grant_bump_tenant_policy_revision'
      AND NOT t.tgisinternal
  ) THEN
    CREATE TRIGGER "mcp_server_grant_bump_tenant_policy_revision"
      AFTER INSERT OR UPDATE OR DELETE ON "mcp_server_grant"
      FOR EACH ROW EXECUTE FUNCTION "ellmgate_bump_tenant_policy_revision"();
  END IF;

  IF NOT EXISTS (
    SELECT 1
    FROM pg_trigger t
    JOIN pg_class c ON c.oid = t.tgrelid
    JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = 'public'
      AND c.relname = 'mcp_tool_grant'
      AND t.tgname = 'mcp_tool_grant_bump_tenant_policy_revision'
      AND NOT t.tgisinternal
  ) THEN
    CREATE TRIGGER "mcp_tool_grant_bump_tenant_policy_revision"
      AFTER INSERT OR UPDATE OR DELETE ON "mcp_tool_grant"
      FOR EACH ROW EXECUTE FUNCTION "ellmgate_bump_tenant_policy_revision"();
  END IF;
END $mig$;

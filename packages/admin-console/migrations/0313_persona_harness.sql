ALTER TABLE "agent_persona" ADD COLUMN IF NOT EXISTS "harness" jsonb;
--> statement-breakpoint
ALTER TABLE "agent_persona" ADD COLUMN IF NOT EXISTS "former_built_in" boolean DEFAULT false NOT NULL;
--> statement-breakpoint
ALTER TABLE "agent_persona" DROP CONSTRAINT IF EXISTS "agent_persona_harness_object_check";
--> statement-breakpoint
ALTER TABLE "agent_persona" ADD CONSTRAINT "agent_persona_harness_object_check"
  CHECK ("harness" IS NULL OR jsonb_typeof("harness") = 'object') NOT VALID;
--> statement-breakpoint
ALTER TABLE "agent_persona" VALIDATE CONSTRAINT "agent_persona_harness_object_check";
--> statement-breakpoint
ALTER TABLE "agent_persona" DROP CONSTRAINT IF EXISTS "agent_persona_harness_size_check";
--> statement-breakpoint
ALTER TABLE "agent_persona" ADD CONSTRAINT "agent_persona_harness_size_check"
  CHECK ("harness" IS NULL OR pg_column_size("harness") <= 4194304) NOT VALID;
--> statement-breakpoint
ALTER TABLE "agent_persona" VALIDATE CONSTRAINT "agent_persona_harness_size_check";
--> statement-breakpoint
ALTER TABLE "tenant" ADD COLUMN IF NOT EXISTS "improvement_policy" jsonb;
--> statement-breakpoint
ALTER TABLE "tenant" DROP CONSTRAINT IF EXISTS "tenant_improvement_policy_object_check";
--> statement-breakpoint
ALTER TABLE "tenant" ADD CONSTRAINT "tenant_improvement_policy_object_check"
  CHECK ("improvement_policy" IS NULL OR jsonb_typeof("improvement_policy") = 'object') NOT VALID;
--> statement-breakpoint
ALTER TABLE "tenant" VALIDATE CONSTRAINT "tenant_improvement_policy_object_check";
--> statement-breakpoint
ALTER TABLE "tenant" DROP CONSTRAINT IF EXISTS "tenant_improvement_policy_size_check";
--> statement-breakpoint
ALTER TABLE "tenant" ADD CONSTRAINT "tenant_improvement_policy_size_check"
  CHECK ("improvement_policy" IS NULL OR pg_column_size("improvement_policy") <= 131072) NOT VALID;
--> statement-breakpoint
ALTER TABLE "tenant" VALIDATE CONSTRAINT "tenant_improvement_policy_size_check";
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "persona_availability" (
  "tenant_id" uuid NOT NULL REFERENCES "tenant"("id") ON DELETE CASCADE,
  "persona_name" varchar(128) NOT NULL CHECK ("persona_name" ~ '^[a-z0-9][a-z0-9-]*$'),
  "apps" varchar(16)[] CHECK (
    "apps" IS NULL
    OR ("apps" <@ ARRAY['desktop', 'tui', 'vscode', 'webui', 'bots']::varchar(16)[] AND cardinality("apps") <= 5)
  ),
  "user_ids" uuid[] CHECK (
    "user_ids" IS NULL OR (cardinality("user_ids") <= 500 AND array_position("user_ids", NULL) IS NULL)
  ),
  "role_ids" uuid[] CHECK (
    "role_ids" IS NULL OR (cardinality("role_ids") <= 500 AND array_position("role_ids", NULL) IS NULL)
  ),
  "department_ids" uuid[] CHECK (
    "department_ids" IS NULL OR (cardinality("department_ids") <= 500 AND array_position("department_ids", NULL) IS NULL)
  ),
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  "updated_at" timestamp with time zone DEFAULT now() NOT NULL,
  PRIMARY KEY ("tenant_id", "persona_name")
);
--> statement-breakpoint
ALTER TABLE "persona_availability" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "persona_availability" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
DO $mig$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_policies
    WHERE tablename = 'persona_availability' AND policyname = 'persona_availability_tenant_isolation'
  ) THEN
    CREATE POLICY "persona_availability_tenant_isolation" ON "persona_availability"
      FOR ALL
      USING ("ellmgate_tenant_rls_check"("tenant_id"))
      WITH CHECK ("ellmgate_tenant_rls_check"("tenant_id"));
  END IF;
END
$mig$;
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "persona_retirement_note" (
  "id" bigserial PRIMARY KEY,
  "tenant_id" uuid NOT NULL REFERENCES "tenant"("id") ON DELETE CASCADE,
  "persona_id" uuid NOT NULL,
  "name" varchar(128) NOT NULL,
  "step" varchar(32) NOT NULL CHECK ("step" IN ('removed', 'kept')),
  "persona" jsonb,
  "switched_off" boolean DEFAULT false NOT NULL,
  "recorded_at" timestamp with time zone DEFAULT now() NOT NULL,
  CONSTRAINT "persona_retirement_note_persona_only_when_removed_check"
    CHECK (("step" = 'removed') = ("persona" IS NOT NULL))
);
--> statement-breakpoint
ALTER TABLE "persona_retirement_note" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "persona_retirement_note" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
DO $mig$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_policies
    WHERE tablename = 'persona_retirement_note' AND policyname = 'persona_retirement_note_tenant_isolation'
  ) THEN
    CREATE POLICY "persona_retirement_note_tenant_isolation" ON "persona_retirement_note"
      FOR ALL
      USING ("ellmgate_tenant_rls_check"("tenant_id"))
      WITH CHECK ("ellmgate_tenant_rls_check"("tenant_id"));
  END IF;
END
$mig$;
--> statement-breakpoint
SELECT set_config('app.rls_bypass', 'true', true);
CREATE TEMPORARY TABLE "retired_persona_seed" ON COMMIT DROP AS
SELECT * FROM (VALUES
  (
    'orchestrator',
    'Master orchestrator agent. Analyzes requests, delegates to specialized sub-agents, and synthesizes results. Never performs implementation directly.',
    'primary',
    '39d188c57bed6b8c3824024af3911a2c',
    '#4A90D9',
    '{"*": "allow", "edit": "deny", "write": "deny", "patch": "deny", "multiedit": "deny", "question": "allow", "plan_enter": "allow", "plan_exit": "allow"}'::jsonb
  ),
  (
    'security-review',
    'Security analysis of code changes. Read-only, identifies OWASP Top 10 vulnerabilities.',
    'subagent',
    md5('You are the security review agent. Analyze code for security vulnerabilities including OWASP Top 10, injection attacks, authentication issues, and data exposure. You are read-only and cannot modify files.'),
    '#E74C3C',
    '{"*": "deny", "grep": "allow", "glob": "allow", "list": "allow", "read": "allow", "bash": "deny", "edit": "deny", "write": "deny"}'::jsonb
  ),
  (
    'code-review',
    'Code quality review. Read-only, identifies bugs, patterns, and improvement opportunities.',
    'subagent',
    md5('You are the code review agent. Analyze code for quality issues, bugs, anti-patterns, and improvement opportunities. You are read-only and cannot modify files.'),
    '#3498DB',
    '{"*": "deny", "grep": "allow", "glob": "allow", "list": "allow", "read": "allow", "bash": "deny", "edit": "deny", "write": "deny"}'::jsonb
  ),
  (
    'documentation',
    'Documentation updates. Can only write to *.md files.',
    'subagent',
    md5('You are the documentation agent. Write and update documentation files. You can only modify Markdown (.md) files.'),
    '#2ECC71',
    '{"*": "deny", "grep": "allow", "glob": "allow", "list": "allow", "read": "allow", "edit": {"*.md": "allow", "*": "deny"}, "write": {"*.md": "allow", "*": "deny"}}'::jsonb
  ),
  (
    'test-writer',
    'Test generation. Can only write to *.test.* and *.spec.* files.',
    'subagent',
    md5('You are the test writer agent. Generate comprehensive tests for the codebase. You can only modify test files (*.test.* and *.spec.*).'),
    '#9B59B6',
    '{"*": "deny", "grep": "allow", "glob": "allow", "list": "allow", "read": "allow", "edit": {"*.test.*": "allow", "*.spec.*": "allow", "*": "deny"}, "write": {"*.test.*": "allow", "*.spec.*": "allow", "*": "deny"}}'::jsonb
  )
) AS "seed"("name", "description", "mode", "prompt_md5", "color", "permission");
CREATE TEMPORARY TABLE "retired_persona_untouched" ON COMMIT DROP AS
SELECT "persona"."id",
  (
    "persona"."enabled" = false
    AND NOT (jsonb_typeof("tenant"."disabled_native_agents") = 'array' AND "tenant"."disabled_native_agents" ? "persona"."name")
  ) AS "adds_switch"
FROM "agent_persona" AS "persona"
JOIN "retired_persona_seed" AS "seed" ON "seed"."name" = "persona"."name"
JOIN "tenant" ON "tenant"."id" = "persona"."tenant_id"
WHERE "persona"."description" IS NOT DISTINCT FROM "seed"."description"
  AND "persona"."specialty" IS NULL
  AND "persona"."mode" = "seed"."mode"
  AND md5("persona"."prompt") = "seed"."prompt_md5"
  AND "persona"."color" IS NOT DISTINCT FROM "seed"."color"
  AND "persona"."hidden" = false
  AND "persona"."model_strategy" = 'inherit'
  AND "persona"."model" IS NULL
  AND "persona"."routing_rules" = '[]'::jsonb
  AND "persona"."permission" = "seed"."permission"
  AND "tenant"."default_persona_name" IS DISTINCT FROM "persona"."name"
  AND "tenant"."console_assistant_persona_name" IS DISTINCT FROM "persona"."name"
  AND NOT (
    jsonb_typeof("tenant"."default_agents") = 'object'
    AND EXISTS (
      SELECT 1 FROM jsonb_each_text("tenant"."default_agents") AS "pin" WHERE "pin"."value" = "persona"."name"
    )
  )
  AND NOT EXISTS (
    SELECT 1 FROM "mcp_server_grant" WHERE "mcp_server_grant"."principal_agent_persona_id" = "persona"."id"
  )
  AND NOT EXISTS (
    SELECT 1 FROM "mcp_tool_grant" WHERE "mcp_tool_grant"."principal_agent_persona_id" = "persona"."id"
  );
WITH "switched_off" AS (
  SELECT "persona"."tenant_id", array_agg(DISTINCT "persona"."name") AS "names"
  FROM "agent_persona" AS "persona"
  JOIN "retired_persona_untouched" AS "untouched" ON "untouched"."id" = "persona"."id"
  WHERE "untouched"."adds_switch"
  GROUP BY "persona"."tenant_id"
)
UPDATE "tenant"
SET "disabled_native_agents" = coalesce(
  (
    SELECT jsonb_agg(DISTINCT "entry")
    FROM (
      SELECT jsonb_array_elements("tenant"."disabled_native_agents") AS "entry"
      WHERE jsonb_typeof("tenant"."disabled_native_agents") = 'array'
      UNION
      SELECT to_jsonb("name") FROM unnest("switched_off"."names") AS "name"
    ) AS "entries"
  ),
  '[]'::jsonb
)
FROM "switched_off"
WHERE "tenant"."id" = "switched_off"."tenant_id";
WITH "removed" AS (
  DELETE FROM "agent_persona" AS "persona"
  USING "retired_persona_untouched" AS "untouched"
  WHERE "persona"."id" = "untouched"."id"
  RETURNING "persona".*
)
INSERT INTO "persona_retirement_note" ("tenant_id", "persona_id", "name", "step", "persona", "switched_off")
SELECT "removed"."tenant_id", "removed"."id", "removed"."name", 'removed', to_jsonb("removed"), "untouched"."adds_switch"
FROM "removed"
JOIN "retired_persona_untouched" AS "untouched" ON "untouched"."id" = "removed"."id";
WITH "kept" AS (
  UPDATE "agent_persona" AS "persona"
  SET "former_built_in" = true
  FROM "retired_persona_seed" AS "seed"
  WHERE "seed"."name" = "persona"."name" AND "persona"."former_built_in" = false
  RETURNING "persona"."tenant_id", "persona"."id", "persona"."name"
)
INSERT INTO "persona_retirement_note" ("tenant_id", "persona_id", "name", "step")
SELECT "kept"."tenant_id", "kept"."id", "kept"."name", 'kept'
FROM "kept";

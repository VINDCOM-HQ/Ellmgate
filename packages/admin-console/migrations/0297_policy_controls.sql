ALTER TABLE "policy" ADD COLUMN IF NOT EXISTS "controls" jsonb NOT NULL DEFAULT '[]'::jsonb;
--> statement-breakpoint

ALTER TABLE "policy" ADD COLUMN IF NOT EXISTS "on_block" varchar(16) NOT NULL DEFAULT 'inherit';
--> statement-breakpoint

DO $mig$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'policy_controls_array_check') THEN
    ALTER TABLE "policy" ADD CONSTRAINT "policy_controls_array_check" CHECK (jsonb_typeof("controls") = 'array');
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'policy_on_block_check') THEN
    ALTER TABLE "policy" ADD CONSTRAINT "policy_on_block_check"
      CHECK ("on_block" IN ('inherit', 'end_turn', 'continue'));
  END IF;
END
$mig$;
--> statement-breakpoint

CREATE TABLE IF NOT EXISTS "policy_block_settings" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "tenant_id" uuid NOT NULL REFERENCES "tenant"("id") ON DELETE CASCADE,
  "default_mode" varchar(16) NOT NULL DEFAULT 'end_turn',
  "allow_policy_override" boolean NOT NULL DEFAULT false,
  "per_turn_limit" integer NOT NULL DEFAULT 2,
  "per_session_limit" integer NOT NULL DEFAULT 5,
  "updated_by" uuid,
  "created_at" timestamptz NOT NULL DEFAULT now(),
  "updated_at" timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT "policy_block_settings_tenant_uniq" UNIQUE ("tenant_id")
);
--> statement-breakpoint

DO $mig$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'policy_block_settings_values_check') THEN
    ALTER TABLE "policy_block_settings" ADD CONSTRAINT "policy_block_settings_values_check"
      CHECK (
        "default_mode" IN ('end_turn', 'continue')
        AND "per_turn_limit" BETWEEN 1 AND 10
        AND "per_session_limit" BETWEEN 1 AND 10
      );
  END IF;
END
$mig$;
--> statement-breakpoint

ALTER TABLE "policy_block_settings" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "policy_block_settings" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint

DO $mig$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_policies
    WHERE tablename = 'policy_block_settings' AND policyname = 'policy_block_settings_tenant_isolation'
  ) THEN
    CREATE POLICY "policy_block_settings_tenant_isolation" ON "policy_block_settings"
      FOR ALL
      USING ("ellmgate_tenant_rls_check"("tenant_id"))
      WITH CHECK ("ellmgate_tenant_rls_check"("tenant_id"));
  END IF;
END
$mig$;
--> statement-breakpoint

UPDATE "policy"
SET "rules" = '[]'::jsonb,
  "controls" = '[{"id":"block_destructive","version":1,"params":{}}]'::jsonb
WHERE "name" = 'Block destructive commands'
  AND "controls" = '[]'::jsonb
  AND "rules" = '[{"permission":"*","pattern":"*","intent":"delete","recursive":true,"action":"deny"},{"permission":"capability:git_destructive","pattern":"*","action":"deny"}]'::jsonb;
--> statement-breakpoint

UPDATE "policy"
SET "rules" = '[{"permission":"*","pattern":"*","intent":"write","pathPattern":"*.env.*","action":"deny"},{"permission":"*","pattern":"*","intent":"delete","pathPattern":"*.env.*","action":"deny"},{"permission":"*","pattern":"*","intent":"read","pathPattern":"*.env","action":"ask"}]'::jsonb,
  "controls" = '[{"id":"protect_sensitive_files","version":1,"params":{"groups":["env"]}}]'::jsonb
WHERE "name" = 'Protect environment files'
  AND "controls" = '[]'::jsonb
  AND "rules" = '[{"permission":"*","pattern":"*","intent":"write","pathPattern":"*.env","action":"deny"},{"permission":"*","pattern":"*","intent":"delete","pathPattern":"*.env","action":"deny"},{"permission":"*","pattern":"*","intent":"write","pathPattern":"*.env.*","action":"deny"},{"permission":"*","pattern":"*","intent":"delete","pathPattern":"*.env.*","action":"deny"},{"permission":"*","pattern":"*","intent":"read","pathPattern":"*.env","action":"ask"}]'::jsonb;
--> statement-breakpoint

DO $mig$
DECLARE
  "preset" record;
BEGIN
  FOR "preset" IN
    SELECT "expansion", "control"
    FROM (
      VALUES
      (1, '[{"permission":"capability:file_delete","pattern":"*","action":"deny"},{"permission":"capability:network_outbound","pattern":"*","action":"deny"},{"permission":"capability:network_listen","pattern":"*","action":"deny"},{"permission":"capability:system_admin","pattern":"*","action":"deny"},{"permission":"capability:privilege_escalation","pattern":"*","action":"deny"},{"permission":"capability:arbitrary_code","pattern":"*","action":"deny"},{"permission":"capability:container_exec","pattern":"*","action":"deny"},{"permission":"capability:destructive_io","pattern":"*","action":"deny"},{"permission":"capability:disk_write_bulk","pattern":"*","action":"deny"}]'::jsonb, '{"id":"maximum_restriction","version":1,"params":{}}'::jsonb),
      (2, '[{"permission":"capability:file_write","pattern":"*","action":"deny"},{"permission":"capability:file_delete","pattern":"*","action":"deny"},{"permission":"capability:file_permission","pattern":"*","action":"deny"},{"permission":"capability:destructive_io","pattern":"*","action":"deny"},{"permission":"capability:disk_write_bulk","pattern":"*","action":"deny"},{"permission":"capability:package_install","pattern":"*","action":"deny"}]'::jsonb, '{"id":"read_only","version":2,"params":{}}'::jsonb),
      (3, '[{"permission":"capability:file_delete","pattern":"*","action":"deny"},{"permission":"capability:destructive_io","pattern":"*","action":"deny"},{"permission":"capability:git_destructive","pattern":"*","action":"deny"},{"permission":"capability:disk_write_bulk","pattern":"*","action":"deny"}]'::jsonb, '{"id":"block_destructive","version":1,"params":{}}'::jsonb),
      (4, '[{"permission":"capability:file_write","pattern":"*","action":"ask"},{"permission":"capability:file_delete","pattern":"*","action":"ask"}]'::jsonb, '{"id":"approve_edits","version":1,"params":{}}'::jsonb),
      (5, '[{"permission":"capability:file_write","pattern":"*","action":"deny"},{"permission":"capability:file_delete","pattern":"*","action":"deny"}]'::jsonb, '{"id":"read_only","version":2,"params":{}}'::jsonb),
      (6, '[{"permission":"capability:network_outbound","pattern":"*","action":"deny"},{"permission":"capability:network_listen","pattern":"*","action":"deny"}]'::jsonb, '{"id":"block_network","version":1,"params":{}}'::jsonb)
    ) AS "presets"("position", "expansion", "control")
    ORDER BY "position"
  LOOP
    UPDATE "policy" AS "stored"
    SET "rules" = COALESCE(
        (
          SELECT jsonb_agg("kept"."rule" ORDER BY "kept"."ordinal")
          FROM jsonb_array_elements("stored"."rules") WITH ORDINALITY AS "kept"("rule", "ordinal")
          WHERE NOT EXISTS (
            SELECT 1 FROM jsonb_array_elements("preset"."expansion") AS "dropped"("rule")
            WHERE "dropped"."rule" = "kept"."rule"
          )
        ),
        '[]'::jsonb
      ),
      "controls" = "stored"."controls" || jsonb_build_array("preset"."control")
    WHERE "stored"."type" IN ('tool', 'tool_permission')
      AND jsonb_typeof("stored"."rules") = 'array'
      AND NOT EXISTS (
        SELECT 1 FROM jsonb_array_elements("preset"."expansion") AS "wanted"("rule")
        WHERE NOT EXISTS (
          SELECT 1 FROM jsonb_array_elements("stored"."rules") AS "held"("rule")
          WHERE "held"."rule" = "wanted"."rule"
        )
      )
      AND NOT EXISTS (
        SELECT 1 FROM jsonb_array_elements("stored"."controls") AS "present"("control")
        WHERE "present"."control" ->> 'id' = "preset"."control" ->> 'id'
      );
  END LOOP;
END
$mig$;
--> statement-breakpoint

DO $mig$
DECLARE
  "file_group" record;
  "expansion" jsonb;
BEGIN
  FOR "file_group" IN
    SELECT "group_id", "path_pattern"
    FROM (
      VALUES
      (1, 'env', '*.env'),
      (2, 'key', '*.key'),
      (3, 'pem', '*.pem'),
      (4, 'sql', '*.sql'),
      (5, 'lock', '*.lock'),
      (6, 'github', '*.github/*'),
      (7, 'docker', '*Dockerfile*'),
      (8, 'config', '*.config.*')
    ) AS "groups"("position", "group_id", "path_pattern")
    ORDER BY "position"
  LOOP
    "expansion" := jsonb_build_array(
      jsonb_build_object('permission', '*', 'pattern', '*', 'intent', 'write', 'pathPattern', "file_group"."path_pattern", 'action', 'deny'),
      jsonb_build_object('permission', '*', 'pattern', '*', 'intent', 'delete', 'pathPattern', "file_group"."path_pattern", 'action', 'deny')
    );
    UPDATE "policy" AS "stored"
    SET "rules" = COALESCE(
        (
          SELECT jsonb_agg("kept"."rule" ORDER BY "kept"."ordinal")
          FROM jsonb_array_elements("stored"."rules") WITH ORDINALITY AS "kept"("rule", "ordinal")
          WHERE NOT EXISTS (
            SELECT 1 FROM jsonb_array_elements("expansion") AS "dropped"("rule")
            WHERE "dropped"."rule" = "kept"."rule"
          )
        ),
        '[]'::jsonb
      ),
      "controls" = CASE
        WHEN EXISTS (
          SELECT 1 FROM jsonb_array_elements("stored"."controls") AS "present"("control")
          WHERE "present"."control" ->> 'id' = 'protect_sensitive_files'
        )
        THEN (
          SELECT jsonb_agg(
            CASE
              WHEN "entry"."control" ->> 'id' = 'protect_sensitive_files'
              THEN jsonb_set(
                "entry"."control",
                '{params,groups}',
                COALESCE("entry"."control" #> '{params,groups}', '[]'::jsonb) || to_jsonb("file_group"."group_id")
              )
              ELSE "entry"."control"
            END
            ORDER BY "entry"."ordinal"
          )
          FROM jsonb_array_elements("stored"."controls") WITH ORDINALITY AS "entry"("control", "ordinal")
        )
        ELSE "stored"."controls" || jsonb_build_array(
          jsonb_build_object(
            'id', 'protect_sensitive_files',
            'version', 1,
            'params', jsonb_build_object('groups', jsonb_build_array("file_group"."group_id"))
          )
        )
      END
    WHERE "stored"."type" IN ('tool', 'tool_permission')
      AND jsonb_typeof("stored"."rules") = 'array'
      AND NOT EXISTS (
        SELECT 1 FROM jsonb_array_elements("expansion") AS "wanted"("rule")
        WHERE NOT EXISTS (
          SELECT 1 FROM jsonb_array_elements("stored"."rules") AS "held"("rule")
          WHERE "held"."rule" = "wanted"."rule"
        )
      )
      AND NOT EXISTS (
        SELECT 1 FROM jsonb_array_elements("stored"."controls") AS "present"("control")
        WHERE "present"."control" ->> 'id' = 'protect_sensitive_files'
          AND COALESCE("present"."control" #> '{params,groups}', '[]'::jsonb) ? "file_group"."group_id"
      );
  END LOOP;
END
$mig$;

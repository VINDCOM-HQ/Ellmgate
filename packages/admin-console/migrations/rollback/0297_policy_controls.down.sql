UPDATE "policy"
SET "rules" = '[{"permission":"*","pattern":"*","intent":"delete","recursive":true,"action":"deny"},{"permission":"capability:git_destructive","pattern":"*","action":"deny"}]'::jsonb,
  "controls" = '[]'::jsonb
WHERE "name" = 'Block destructive commands'
  AND "rules" = '[]'::jsonb
  AND "controls" = '[{"id":"block_destructive","version":1,"params":{}}]'::jsonb;
--> statement-breakpoint

UPDATE "policy"
SET "rules" = '[{"permission":"*","pattern":"*","intent":"write","pathPattern":"*.env","action":"deny"},{"permission":"*","pattern":"*","intent":"delete","pathPattern":"*.env","action":"deny"},{"permission":"*","pattern":"*","intent":"write","pathPattern":"*.env.*","action":"deny"},{"permission":"*","pattern":"*","intent":"delete","pathPattern":"*.env.*","action":"deny"},{"permission":"*","pattern":"*","intent":"read","pathPattern":"*.env","action":"ask"}]'::jsonb,
  "controls" = '[]'::jsonb
WHERE "name" = 'Protect environment files'
  AND "rules" = '[{"permission":"*","pattern":"*","intent":"write","pathPattern":"*.env.*","action":"deny"},{"permission":"*","pattern":"*","intent":"delete","pathPattern":"*.env.*","action":"deny"},{"permission":"*","pattern":"*","intent":"read","pathPattern":"*.env","action":"ask"}]'::jsonb
  AND "controls" = '[{"id":"protect_sensitive_files","version":1,"params":{"groups":["env"]}}]'::jsonb;
--> statement-breakpoint

WITH "expansions"("control_id", "expansion") AS (
  VALUES
  ('no_shell', '[{"permission":"bash","pattern":"*","action":"deny"}]'::jsonb),
  ('read_only', '[{"permission":"capability:file_write","pattern":"*","action":"deny"},{"permission":"capability:file_delete","pattern":"*","action":"deny"},{"permission":"capability:file_permission","pattern":"*","action":"deny"},{"permission":"capability:destructive_io","pattern":"*","action":"deny"},{"permission":"capability:disk_write_bulk","pattern":"*","action":"deny"},{"permission":"capability:package_install","pattern":"*","action":"deny"}]'::jsonb),
  ('no_delete', '[{"permission":"capability:file_delete","pattern":"*","action":"deny"}]'::jsonb),
  ('block_destructive', '[{"permission":"capability:file_delete","pattern":"*","action":"deny"},{"permission":"capability:destructive_io","pattern":"*","action":"deny"},{"permission":"capability:git_destructive","pattern":"*","action":"deny"},{"permission":"capability:disk_write_bulk","pattern":"*","action":"deny"}]'::jsonb),
  ('block_network', '[{"permission":"capability:network_outbound","pattern":"*","action":"deny"},{"permission":"capability:network_listen","pattern":"*","action":"deny"}]'::jsonb),
  ('no_package_install', '[{"permission":"capability:package_install","pattern":"*","action":"deny"}]'::jsonb),
  ('no_code_execution', '[{"permission":"capability:arbitrary_code","pattern":"*","action":"deny"},{"permission":"capability:container_exec","pattern":"*","action":"deny"}]'::jsonb),
  ('no_system_admin', '[{"permission":"capability:system_admin","pattern":"*","action":"deny"},{"permission":"capability:privilege_escalation","pattern":"*","action":"deny"},{"permission":"capability:process_control","pattern":"*","action":"deny"}]'::jsonb),
  ('no_containers', '[{"permission":"capability:container_exec","pattern":"*","action":"deny"}]'::jsonb),
  ('approve_edits', '[{"permission":"capability:file_write","pattern":"*","action":"ask"},{"permission":"capability:file_delete","pattern":"*","action":"ask"}]'::jsonb),
  ('maximum_restriction', '[{"permission":"capability:file_delete","pattern":"*","action":"deny"},{"permission":"capability:destructive_io","pattern":"*","action":"deny"},{"permission":"capability:git_destructive","pattern":"*","action":"deny"},{"permission":"capability:disk_write_bulk","pattern":"*","action":"deny"},{"permission":"capability:network_outbound","pattern":"*","action":"deny"},{"permission":"capability:network_listen","pattern":"*","action":"deny"},{"permission":"capability:package_install","pattern":"*","action":"deny"},{"permission":"capability:arbitrary_code","pattern":"*","action":"deny"},{"permission":"capability:container_exec","pattern":"*","action":"deny"},{"permission":"capability:system_admin","pattern":"*","action":"deny"},{"permission":"capability:privilege_escalation","pattern":"*","action":"deny"},{"permission":"capability:process_control","pattern":"*","action":"deny"}]'::jsonb)
),
"file_groups"("group_id", "path_pattern") AS (
  VALUES
  ('env', '*.env'),
  ('key', '*.key'),
  ('pem', '*.pem'),
  ('sql', '*.sql'),
  ('lock', '*.lock'),
  ('github', '*.github/*'),
  ('docker', '*Dockerfile*'),
  ('config', '*.config.*')
)
UPDATE "policy" AS "stored"
SET "rules" = "stored"."rules" || COALESCE(
  (
    SELECT jsonb_agg("restored"."rule" ORDER BY "restored"."position")
    FROM (
      SELECT "candidate"."rule", min("candidate"."position") AS "position"
      FROM (
        SELECT "listed"."rule", "control"."ordinal" * 1000 + "listed"."ordinal" AS "position"
        FROM jsonb_array_elements("stored"."controls") WITH ORDINALITY AS "control"("entry", "ordinal")
        JOIN "expansions" ON "expansions"."control_id" = "control"."entry" ->> 'id'
        CROSS JOIN jsonb_array_elements("expansions"."expansion") WITH ORDINALITY AS "listed"("rule", "ordinal")
        UNION ALL
        SELECT
          jsonb_build_object('permission', '*', 'pattern', '*', 'intent', "intent"."kind", 'pathPattern', "file_groups"."path_pattern", 'action', 'deny'),
          "control"."ordinal" * 1000 + "chosen"."ordinal" * 2 + "intent"."offset"
        FROM jsonb_array_elements("stored"."controls") WITH ORDINALITY AS "control"("entry", "ordinal")
        CROSS JOIN jsonb_array_elements_text(
          CASE
            WHEN jsonb_typeof("control"."entry" #> '{params,groups}') = 'array' THEN "control"."entry" #> '{params,groups}'
            ELSE '[]'::jsonb
          END
        ) WITH ORDINALITY AS "chosen"("group_id", "ordinal")
        JOIN "file_groups" ON "file_groups"."group_id" = "chosen"."group_id"
        CROSS JOIN (VALUES ('write', 0), ('delete', 1)) AS "intent"("kind", "offset")
        WHERE "control"."entry" ->> 'id' = 'protect_sensitive_files'
      ) AS "candidate"
      WHERE NOT EXISTS (
        SELECT 1 FROM jsonb_array_elements("stored"."rules") AS "held"("rule")
        WHERE "held"."rule" = "candidate"."rule"
      )
      GROUP BY "candidate"."rule"
    ) AS "restored"
  ),
  '[]'::jsonb
)
WHERE jsonb_typeof("stored"."controls") = 'array'
  AND "stored"."controls" <> '[]'::jsonb
  AND jsonb_typeof("stored"."rules") = 'array';
--> statement-breakpoint

DROP TABLE IF EXISTS "policy_block_settings";
--> statement-breakpoint

ALTER TABLE "policy" DROP CONSTRAINT IF EXISTS "policy_on_block_check";
--> statement-breakpoint
ALTER TABLE "policy" DROP CONSTRAINT IF EXISTS "policy_controls_array_check";
--> statement-breakpoint
ALTER TABLE "policy" DROP COLUMN IF EXISTS "on_block";
--> statement-breakpoint
ALTER TABLE "policy" DROP COLUMN IF EXISTS "controls";
--> statement-breakpoint

DELETE FROM "__migrations" WHERE "name" = '0297_policy_controls';

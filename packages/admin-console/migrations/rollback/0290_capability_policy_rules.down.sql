UPDATE "policy"
SET "rules" = '[{"permission":"bash","pattern":"rm -rf *","action":"deny"},{"permission":"bash","pattern":"git push --force*","action":"deny"}]'::jsonb
WHERE "name" = 'Block destructive commands'
  AND "rules" = '[{"permission":"*","pattern":"*","intent":"delete","recursive":true,"action":"deny"},{"permission":"capability:git_destructive","pattern":"*","action":"deny"}]'::jsonb;
--> statement-breakpoint

UPDATE "policy"
SET "rules" = '[{"permission":"edit","pattern":"*.env","action":"deny"},{"permission":"edit","pattern":"*.env.*","action":"deny"},{"permission":"read","pattern":"*.env","action":"ask"}]'::jsonb
WHERE "name" = 'Protect environment files'
  AND "rules" = '[{"permission":"*","pattern":"*","intent":"write","pathPattern":"*.env","action":"deny"},{"permission":"*","pattern":"*","intent":"delete","pathPattern":"*.env","action":"deny"},{"permission":"*","pattern":"*","intent":"write","pathPattern":"*.env.*","action":"deny"},{"permission":"*","pattern":"*","intent":"delete","pathPattern":"*.env.*","action":"deny"},{"permission":"*","pattern":"*","intent":"read","pathPattern":"*.env","action":"ask"}]'::jsonb;
--> statement-breakpoint

UPDATE "policy" AS "stored"
SET "rules" = (
  SELECT COALESCE(
    jsonb_agg(
      CASE
        WHEN "rule" ->> 'permission' IN (
          'capability:file_delete', 'capability:file_permission', 'capability:network_outbound',
          'capability:network_listen', 'capability:process_control', 'capability:package_install',
          'capability:system_admin', 'capability:privilege_escalation', 'capability:arbitrary_code',
          'capability:container_exec', 'capability:git_destructive', 'capability:destructive_io',
          'capability:disk_write_bulk'
        )
        THEN jsonb_set("rule", '{permission}', to_jsonb('bash:' || substring("rule" ->> 'permission' FROM 12)))
        ELSE "rule"
      END
      ORDER BY "ordinal"
    ),
    '[]'::jsonb
  )
  FROM jsonb_array_elements("stored"."rules") WITH ORDINALITY AS "rules"("rule", "ordinal")
)
WHERE jsonb_typeof("stored"."rules") = 'array' AND "stored"."rules"::text LIKE '%"capability:%';

--> statement-breakpoint

DELETE FROM "__migrations" WHERE "name" = '0290_capability_policy_rules';

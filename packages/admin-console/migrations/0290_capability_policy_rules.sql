UPDATE "policy"
SET "rules" = '[{"permission":"*","pattern":"*","intent":"delete","recursive":true,"action":"deny"},{"permission":"capability:git_destructive","pattern":"*","action":"deny"}]'::jsonb
WHERE "name" = 'Block destructive commands'
  AND "rules" = '[{"permission":"bash","pattern":"rm -rf *","action":"deny"},{"permission":"bash","pattern":"git push --force*","action":"deny"}]'::jsonb;
--> statement-breakpoint

UPDATE "policy"
SET "rules" = '[{"permission":"*","pattern":"*","intent":"write","pathPattern":"*.env","action":"deny"},{"permission":"*","pattern":"*","intent":"delete","pathPattern":"*.env","action":"deny"},{"permission":"*","pattern":"*","intent":"write","pathPattern":"*.env.*","action":"deny"},{"permission":"*","pattern":"*","intent":"delete","pathPattern":"*.env.*","action":"deny"},{"permission":"*","pattern":"*","intent":"read","pathPattern":"*.env","action":"ask"}]'::jsonb
WHERE "name" = 'Protect environment files'
  AND "rules" = '[{"permission":"edit","pattern":"*.env","action":"deny"},{"permission":"edit","pattern":"*.env.*","action":"deny"},{"permission":"read","pattern":"*.env","action":"ask"}]'::jsonb;
--> statement-breakpoint

UPDATE "policy" AS "stored"
SET "rules" = (
  SELECT COALESCE(
    jsonb_agg(
      CASE
        WHEN "rule" ->> 'permission' IN (
          'bash:file_delete', 'bash:file_permission', 'bash:network_outbound', 'bash:network_listen',
          'bash:process_control', 'bash:package_install', 'bash:system_admin', 'bash:privilege_escalation',
          'bash:arbitrary_code', 'bash:container_exec', 'bash:git_destructive', 'bash:destructive_io',
          'bash:disk_write_bulk'
        )
        THEN jsonb_set("rule", '{permission}', to_jsonb('capability:' || substring("rule" ->> 'permission' FROM 6)))
        ELSE "rule"
      END
      ORDER BY "ordinal"
    ),
    '[]'::jsonb
  )
  FROM jsonb_array_elements("stored"."rules") WITH ORDINALITY AS "rules"("rule", "ordinal")
)
WHERE jsonb_typeof("stored"."rules") = 'array' AND "stored"."rules"::text LIKE '%"bash:%';

UPDATE "policy" AS "stored"
SET "rules" = (
  SELECT COALESCE(
    jsonb_agg(
      CASE
        WHEN "rule" ->> 'action' = 'askAllowSession' THEN jsonb_set("rule", '{action}', to_jsonb('ask_allow_session'::text))
        ELSE "rule"
      END
      ORDER BY "ordinal"
    ),
    '[]'::jsonb
  )
  FROM jsonb_array_elements("stored"."rules") WITH ORDINALITY AS "rules"("rule", "ordinal")
)
WHERE jsonb_typeof("stored"."rules") = 'array' AND "stored"."rules"::text LIKE '%"askAllowSession"%';
--> statement-breakpoint

UPDATE "agent_persona" AS "persona"
SET "permission" = (
  SELECT COALESCE(
    jsonb_object_agg(
      "tool",
      CASE
        WHEN jsonb_typeof("value") = 'string' AND "value" #>> '{}' = 'askAllowSession' THEN to_jsonb('ask_allow_session'::text)
        WHEN jsonb_typeof("value") = 'object' THEN (
          SELECT COALESCE(
            jsonb_object_agg(
              "pattern",
              CASE WHEN "action" #>> '{}' = 'askAllowSession' THEN to_jsonb('ask_allow_session'::text) ELSE "action" END
            ),
            '{}'::jsonb
          )
          FROM jsonb_each("value") AS "patterns"("pattern", "action")
        )
        ELSE "value"
      END
    ),
    '{}'::jsonb
  )
  FROM jsonb_each("persona"."permission") AS "tools"("tool", "value")
)
WHERE jsonb_typeof("persona"."permission") = 'object' AND "persona"."permission"::text LIKE '%"askAllowSession"%';
--> statement-breakpoint

UPDATE "tool_permission" SET "action" = 'ask_allow_session' WHERE "action" = 'askAllowSession';

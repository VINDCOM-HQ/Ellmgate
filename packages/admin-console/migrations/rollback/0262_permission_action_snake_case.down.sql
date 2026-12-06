UPDATE "policy" AS "stored"
SET "rules" = (
  SELECT COALESCE(
    jsonb_agg(
      CASE
        WHEN "rule" ->> 'action' = 'ask_allow_session' THEN jsonb_set("rule", '{action}', to_jsonb('askAllowSession'::text))
        ELSE "rule"
      END
      ORDER BY "ordinal"
    ),
    '[]'::jsonb
  )
  FROM jsonb_array_elements("stored"."rules") WITH ORDINALITY AS "rules"("rule", "ordinal")
)
WHERE jsonb_typeof("stored"."rules") = 'array' AND "stored"."rules"::text LIKE '%"ask_allow_session"%';
--> statement-breakpoint

UPDATE "agent_persona" AS "persona"
SET "permission" = (
  SELECT COALESCE(
    jsonb_object_agg(
      "tool",
      CASE
        WHEN jsonb_typeof("value") = 'string' AND "value" #>> '{}' = 'ask_allow_session' THEN to_jsonb('askAllowSession'::text)
        WHEN jsonb_typeof("value") = 'object' THEN (
          SELECT COALESCE(
            jsonb_object_agg(
              "pattern",
              CASE WHEN "action" #>> '{}' = 'ask_allow_session' THEN to_jsonb('askAllowSession'::text) ELSE "action" END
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
WHERE jsonb_typeof("persona"."permission") = 'object' AND "persona"."permission"::text LIKE '%"ask_allow_session"%';
--> statement-breakpoint

UPDATE "tool_permission" SET "action" = 'askAllowSession' WHERE "action" = 'ask_allow_session';

--> statement-breakpoint

DELETE FROM "__migrations" WHERE "name" = '0262_permission_action_snake_case';

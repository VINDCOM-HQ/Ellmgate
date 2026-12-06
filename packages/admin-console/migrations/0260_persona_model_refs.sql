ALTER TABLE "agent_persona" DROP CONSTRAINT IF EXISTS "agent_persona_model_strategy_check";
--> statement-breakpoint

UPDATE "agent_persona" SET "model_strategy" = 'user_choice' WHERE "model_strategy" = 'user-choice';
--> statement-breakpoint

ALTER TABLE "agent_persona" ALTER COLUMN "model" TYPE jsonb USING (
  CASE
    WHEN "model" IS NULL OR position('/' IN "model") <= 1 OR position('/' IN "model") = length("model") THEN NULL
    ELSE jsonb_build_object(
      'providerId', split_part("model", '/', 1),
      'modelId', substr("model", position('/' IN "model") + 1)
    )
  END
);
--> statement-breakpoint

UPDATE "agent_persona" AS "persona"
SET "routing_rules" = (
  SELECT COALESCE(
    jsonb_agg(
      ("rule" - 'model' - 'conditions') || jsonb_build_object(
        'model',
        CASE
          WHEN jsonb_typeof("rule" -> 'model') = 'string' AND position('/' IN ("rule" ->> 'model')) > 1 THEN jsonb_build_object(
            'providerId', split_part("rule" ->> 'model', '/', 1),
            'modelId', substr("rule" ->> 'model', position('/' IN ("rule" ->> 'model')) + 1)
          )
          ELSE "rule" -> 'model'
        END,
        'conditions',
        COALESCE(
          (
            SELECT jsonb_agg("condition" || jsonb_build_object('type', replace("condition" ->> 'type', '-', '_')) ORDER BY "position")
            FROM jsonb_array_elements("rule" -> 'conditions') WITH ORDINALITY AS "conditions"("condition", "position")
          ),
          '[]'::jsonb
        )
      )
      ORDER BY "ordinal"
    ),
    '[]'::jsonb
  )
  FROM jsonb_array_elements("persona"."routing_rules") WITH ORDINALITY AS "rules"("rule", "ordinal")
)
WHERE jsonb_typeof("persona"."routing_rules") = 'array' AND jsonb_array_length("persona"."routing_rules") > 0;
--> statement-breakpoint

ALTER TABLE "agent_persona" ADD CONSTRAINT "agent_persona_model_strategy_check"
  CHECK ("model_strategy" IN ('inherit', 'user_choice', 'fixed', 'routed'));

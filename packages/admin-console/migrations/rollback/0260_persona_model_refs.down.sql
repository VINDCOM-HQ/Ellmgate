ALTER TABLE "agent_persona" DROP CONSTRAINT IF EXISTS "agent_persona_model_strategy_check";
--> statement-breakpoint

UPDATE "agent_persona" AS "persona"
SET "routing_rules" = (
  SELECT COALESCE(
    jsonb_agg(
      ("rule" - 'model' - 'conditions') || jsonb_build_object(
        'model',
        CASE
          WHEN jsonb_typeof("rule" -> 'model') = 'object' THEN to_jsonb(("rule" -> 'model' ->> 'providerId') || '/' || ("rule" -> 'model' ->> 'modelId'))
          ELSE "rule" -> 'model'
        END,
        'conditions',
        COALESCE(
          (
            SELECT jsonb_agg("condition" || jsonb_build_object('type', replace("condition" ->> 'type', '_', '-')) ORDER BY "position")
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

ALTER TABLE "agent_persona" ALTER COLUMN "model" TYPE varchar(255) USING (
  CASE
    WHEN "model" IS NULL THEN NULL
    ELSE ("model" ->> 'providerId') || '/' || ("model" ->> 'modelId')
  END
);
--> statement-breakpoint

UPDATE "agent_persona" SET "model_strategy" = 'user-choice' WHERE "model_strategy" = 'user_choice';
--> statement-breakpoint

ALTER TABLE "agent_persona" ADD CONSTRAINT "agent_persona_model_strategy_check"
  CHECK ("model_strategy" IN ('inherit', 'user-choice', 'fixed', 'routed'));

--> statement-breakpoint

DELETE FROM "__migrations" WHERE "name" = '0260_persona_model_refs';

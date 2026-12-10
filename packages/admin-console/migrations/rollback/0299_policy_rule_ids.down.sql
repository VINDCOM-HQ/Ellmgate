UPDATE "policy" AS "stored"
SET "rules" = "stripped"."rules",
  "updated_at" = now()
FROM (
  SELECT
    "listed"."id" AS "policy_id",
    jsonb_agg(
      CASE
        WHEN jsonb_typeof("entry"."rule") = 'object' THEN "entry"."rule" - 'ruleId'
        ELSE "entry"."rule"
      END
      ORDER BY "entry"."position"
    ) AS "rules"
  FROM "policy" AS "listed"
  CROSS JOIN LATERAL jsonb_array_elements("listed"."rules") WITH ORDINALITY AS "entry"("rule", "position")
  WHERE "listed"."type" NOT IN ('content_filter', 'attachment')
    AND jsonb_typeof("listed"."rules") = 'array'
  GROUP BY "listed"."id"
) AS "stripped"
WHERE "stripped"."policy_id" = "stored"."id"
  AND "stripped"."rules" IS DISTINCT FROM "stored"."rules";
--> statement-breakpoint

DELETE FROM "__migrations" WHERE "name" = '0299_policy_rule_ids';

UPDATE "policy" AS "stored"
SET "rules" = "identified"."rules",
  "updated_at" = now()
FROM (
  SELECT
    "numbered"."policy_id",
    jsonb_agg(
      CASE
        WHEN NOT "numbered"."is_rule" OR "numbered"."keeps_id" THEN "numbered"."rule"
        ELSE ("numbered"."rule" - 'ruleId') || jsonb_build_object('ruleId', "numbered"."derived_id")
      END
      ORDER BY "numbered"."position"
    ) AS "rules"
  FROM (
    SELECT
      "listed"."id" AS "policy_id",
      "entry"."rule",
      "entry"."position",
      (
        jsonb_typeof("entry"."rule") = 'object'
        AND jsonb_typeof("entry"."rule" -> 'permission') = 'string'
      ) AS "is_rule",
      (
        jsonb_typeof("entry"."rule") = 'object'
        AND jsonb_typeof("entry"."rule" -> 'ruleId') = 'string'
        AND ("entry"."rule" ->> 'ruleId') ~ '^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$'
        AND row_number() OVER (
          PARTITION BY "listed"."tenant_id", (
            CASE WHEN jsonb_typeof("entry"."rule") = 'object' THEN "entry"."rule" ->> 'ruleId' END
          )
          ORDER BY "listed"."id", "entry"."position"
        ) = 1
      ) AS "keeps_id",
      (
        substr("hashed"."digest", 1, 8) || '-' ||
        substr("hashed"."digest", 9, 4) || '-8' ||
        substr("hashed"."digest", 14, 3) || '-' ||
        substr('89ab', (('x' || substr("hashed"."digest", 17, 1))::bit(4)::integer % 4) + 1, 1) ||
        substr("hashed"."digest", 18, 3) || '-' ||
        substr("hashed"."digest", 21, 12)
      ) AS "derived_id"
    FROM "policy" AS "listed"
    CROSS JOIN LATERAL jsonb_array_elements("listed"."rules") WITH ORDINALITY AS "entry"("rule", "position")
    CROSS JOIN LATERAL (
      SELECT md5('ellmgate-policy-rule:' || "listed"."id"::text || ':' || "entry"."position"::text) AS "digest"
    ) AS "hashed"
    WHERE "listed"."type" NOT IN ('content_filter', 'attachment')
      AND jsonb_typeof("listed"."rules") = 'array'
  ) AS "numbered"
  GROUP BY "numbered"."policy_id"
) AS "identified"
WHERE "identified"."policy_id" = "stored"."id"
  AND "identified"."rules" IS DISTINCT FROM "stored"."rules";

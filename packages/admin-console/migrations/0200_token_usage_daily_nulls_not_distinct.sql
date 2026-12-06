DO $$
DECLARE
  index_ready boolean;
BEGIN
  IF to_regclass('public.token_usage_daily') IS NULL THEN
    RETURN;
  END IF;

  SELECT EXISTS (
    SELECT 1
    FROM pg_index i
    WHERE i.indexrelid = to_regclass('public.token_usage_daily_unique_idx')
      AND i.indisunique
      AND i.indnullsnotdistinct
      AND i.indnatts = 7
  ) INTO index_ready;

  IF index_ready THEN
    RETURN;
  END IF;

  LOCK TABLE "token_usage_daily" IN SHARE ROW EXCLUSIVE MODE;

  WITH ranked AS (
    SELECT
      d.id,
      first_value(d.id) OVER w AS keeper_id,
      row_number() OVER w AS rn
    FROM "token_usage_daily" d
    WINDOW w AS (
      PARTITION BY d.tenant_id, d.user_id, d.agent_id, d.department_id, d.date, d.model, d.provider
      ORDER BY d.updated_at DESC, d.id DESC
    )
  ),
  totals AS (
    SELECT
      r.keeper_id,
      SUM(t.input_tokens) AS input_tokens,
      SUM(t.output_tokens) AS output_tokens,
      SUM(t.reasoning_tokens) AS reasoning_tokens,
      SUM(t.cache_read_tokens) AS cache_read_tokens,
      SUM(t.cache_write_tokens) AS cache_write_tokens,
      SUM(t.cost_micro_cents) AS cost_micro_cents,
      SUM(t.request_count) AS request_count
    FROM ranked r
    JOIN "token_usage_daily" t ON t.id = r.id
    GROUP BY r.keeper_id
    HAVING COUNT(*) > 1
  ),
  merged AS (
    UPDATE "token_usage_daily" d
    SET
      input_tokens = totals.input_tokens,
      output_tokens = totals.output_tokens,
      reasoning_tokens = totals.reasoning_tokens,
      cache_read_tokens = totals.cache_read_tokens,
      cache_write_tokens = totals.cache_write_tokens,
      cost_micro_cents = totals.cost_micro_cents,
      request_count = LEAST(totals.request_count, 2147483647)::integer,
      updated_at = now()
    FROM totals
    WHERE d.id = totals.keeper_id
    RETURNING d.id
  )
  DELETE FROM "token_usage_daily" d
  USING ranked r
  WHERE d.id = r.id
    AND r.rn > 1;

  DROP INDEX IF EXISTS "token_usage_daily_unique_idx";

  CREATE UNIQUE INDEX "token_usage_daily_unique_idx" ON "token_usage_daily" (
    "tenant_id",
    "user_id",
    "agent_id",
    "department_id",
    "date",
    "model",
    "provider"
  ) NULLS NOT DISTINCT;
END $$;

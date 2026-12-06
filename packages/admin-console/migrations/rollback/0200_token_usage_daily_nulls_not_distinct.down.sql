DROP INDEX IF EXISTS "token_usage_daily_unique_idx";
--> statement-breakpoint

CREATE UNIQUE INDEX IF NOT EXISTS "token_usage_daily_unique_idx" ON "token_usage_daily" (
  "tenant_id",
  "user_id",
  "agent_id",
  "department_id",
  "date",
  "model",
  "provider"
);
--> statement-breakpoint

DELETE FROM "__migrations" WHERE "name" = '0200_token_usage_daily_nulls_not_distinct';

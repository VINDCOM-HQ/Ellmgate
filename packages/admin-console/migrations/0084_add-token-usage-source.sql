ALTER TABLE "token_usage_event" ADD COLUMN IF NOT EXISTS "usage_source" varchar(32);

CREATE INDEX IF NOT EXISTS "token_usage_event_tenant_source_idx"
  ON "token_usage_event" ("tenant_id", "usage_source");

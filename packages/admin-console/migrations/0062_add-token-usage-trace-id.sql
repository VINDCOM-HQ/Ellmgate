ALTER TABLE "token_usage_event" ADD COLUMN IF NOT EXISTS "trace_id" varchar(255);

CREATE INDEX IF NOT EXISTS "token_usage_event_tenant_session_idx" ON "token_usage_event" ("tenant_id", "session_id");

CREATE INDEX IF NOT EXISTS "token_usage_event_tenant_trace_idx" ON "token_usage_event" ("tenant_id", "trace_id");

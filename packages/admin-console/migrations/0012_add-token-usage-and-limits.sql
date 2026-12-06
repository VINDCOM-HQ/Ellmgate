-- Token usage tracking and limit enforcement tables
-- Plus pricing column on llm_config

-- Add pricing jsonb column to llm_config (nullable, default null)
ALTER TABLE "llm_config" ADD COLUMN IF NOT EXISTS "pricing" jsonb DEFAULT null;
--> statement-breakpoint

-- Granular per-request usage events reported by agents
CREATE TABLE IF NOT EXISTS "token_usage_event" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "tenant_id" uuid NOT NULL REFERENCES "tenant"("id") ON DELETE CASCADE,
  "user_id" uuid NOT NULL REFERENCES "user"("id") ON DELETE CASCADE,
  "agent_id" uuid REFERENCES "agent_registration"("id") ON DELETE SET NULL,
  "session_id" varchar(255),
  "model" varchar(255) NOT NULL,
  "provider" varchar(128) NOT NULL,
  "input_tokens" integer NOT NULL DEFAULT 0,
  "output_tokens" integer NOT NULL DEFAULT 0,
  "reasoning_tokens" integer NOT NULL DEFAULT 0,
  "cache_read_tokens" integer NOT NULL DEFAULT 0,
  "cache_write_tokens" integer NOT NULL DEFAULT 0,
  "cost_micro_cents" bigint NOT NULL DEFAULT 0,
  "event_time" timestamptz NOT NULL,
  "created_at" timestamptz NOT NULL DEFAULT now()
);
--> statement-breakpoint

CREATE INDEX IF NOT EXISTS "token_usage_event_tenant_time_idx" ON "token_usage_event" ("tenant_id", "event_time");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "token_usage_event_tenant_user_time_idx" ON "token_usage_event" ("tenant_id", "user_id", "event_time");
--> statement-breakpoint

-- Pre-aggregated daily rollups (upserted via ON CONFLICT)
CREATE TABLE IF NOT EXISTS "token_usage_daily" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "tenant_id" uuid NOT NULL REFERENCES "tenant"("id") ON DELETE CASCADE,
  "user_id" uuid REFERENCES "user"("id") ON DELETE CASCADE,
  "agent_id" uuid REFERENCES "agent_registration"("id") ON DELETE SET NULL,
  "date" date NOT NULL,
  "model" varchar(255) NOT NULL,
  "provider" varchar(128) NOT NULL,
  "input_tokens" bigint NOT NULL DEFAULT 0,
  "output_tokens" bigint NOT NULL DEFAULT 0,
  "reasoning_tokens" bigint NOT NULL DEFAULT 0,
  "cache_read_tokens" bigint NOT NULL DEFAULT 0,
  "cache_write_tokens" bigint NOT NULL DEFAULT 0,
  "cost_micro_cents" bigint NOT NULL DEFAULT 0,
  "request_count" integer NOT NULL DEFAULT 0,
  "updated_at" timestamptz NOT NULL DEFAULT now()
);
--> statement-breakpoint

CREATE UNIQUE INDEX IF NOT EXISTS "token_usage_daily_unique_idx" ON "token_usage_daily" ("tenant_id", "user_id", "agent_id", "date", "model", "provider");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "token_usage_daily_tenant_date_idx" ON "token_usage_daily" ("tenant_id", "date");
--> statement-breakpoint

-- Token limits configuration
CREATE TABLE IF NOT EXISTS "token_limit" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "tenant_id" uuid NOT NULL REFERENCES "tenant"("id") ON DELETE CASCADE,
  "name" varchar(255) NOT NULL,
  "target" varchar(16) NOT NULL,
  "role_id" uuid REFERENCES "role"("id") ON DELETE CASCADE,
  "period" varchar(16) NOT NULL,
  "limit_type" varchar(16) NOT NULL,
  "max_tokens" bigint,
  "max_cost_micro_cents" bigint,
  "start_date" timestamptz NOT NULL,
  "end_date" timestamptz,
  "enabled" boolean NOT NULL DEFAULT true,
  "created_at" timestamptz NOT NULL DEFAULT now(),
  "updated_at" timestamptz NOT NULL DEFAULT now()
);
--> statement-breakpoint

CREATE UNIQUE INDEX IF NOT EXISTS "token_limit_tenant_name_idx" ON "token_limit" ("tenant_id", "name");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "token_limit_tenant_idx" ON "token_limit" ("tenant_id");

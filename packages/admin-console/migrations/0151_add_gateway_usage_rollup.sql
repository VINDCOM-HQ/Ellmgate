CREATE TABLE IF NOT EXISTS "gateway_usage_rollup" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "tenant_id" uuid NOT NULL REFERENCES "tenant"("id") ON DELETE CASCADE,
  "integration_access_key_id" uuid NOT NULL REFERENCES "integration_access_key"("id") ON DELETE CASCADE,
  "period_type" text NOT NULL,
  "period_start" date NOT NULL,
  "source_surface" text NOT NULL DEFAULT '',
  "provider" varchar(128) NOT NULL DEFAULT '',
  "model" varchar(256) NOT NULL DEFAULT '',
  "request_count" bigint NOT NULL DEFAULT 0,
  "token_count" bigint NOT NULL DEFAULT 0,
  "estimated_cost_micro_cents" bigint,
  "omitted_token_count" bigint NOT NULL DEFAULT 0,
  "omitted_cost_count" bigint NOT NULL DEFAULT 0,
  "completeness_status" text NOT NULL,
  "updated_at" timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT "gateway_usage_rollup_period_check" CHECK (
    "period_type" IN ('daily', 'monthly')
  ),
  CONSTRAINT "gateway_usage_rollup_completeness_check" CHECK (
    "completeness_status" IN (
      'complete',
      'cost_omitted',
      'tokens_omitted',
      'tokens_and_cost_omitted'
    )
  ),
  CONSTRAINT "gateway_usage_rollup_request_count_check" CHECK ("request_count" >= 0),
  CONSTRAINT "gateway_usage_rollup_token_count_check" CHECK ("token_count" >= 0),
  CONSTRAINT "gateway_usage_rollup_omitted_token_check" CHECK ("omitted_token_count" >= 0),
  CONSTRAINT "gateway_usage_rollup_omitted_cost_check" CHECK ("omitted_cost_count" >= 0),
  CONSTRAINT "gateway_usage_rollup_cost_check" CHECK (
    "estimated_cost_micro_cents" IS NULL OR "estimated_cost_micro_cents" >= 0
  ),
  CONSTRAINT "gateway_usage_rollup_source_surface_check" CHECK (
    "source_surface" = ''
    OR "source_surface" IN (
      'gateway_chat',
      'gateway_chat_stream',
      'gateway_responses',
      'gateway_embeddings'
    )
  ),
  CONSTRAINT "gateway_usage_rollup_provider_check" CHECK (
    "provider" = ''
    OR (
      char_length(trim("provider")) > 0
      AND char_length("provider") <= 128
      AND "provider" = lower("provider")
      AND "provider" !~ '[^a-z0-9_./:-]'
    )
  ),
  CONSTRAINT "gateway_usage_rollup_model_check" CHECK (
    "model" = ''
    OR (
      char_length(trim("model")) > 0
      AND char_length("model") <= 256
      AND "model" = lower("model")
      AND "model" !~ '[^a-z0-9_./:-]'
    )
  )
);
--> statement-breakpoint

CREATE UNIQUE INDEX IF NOT EXISTS "gateway_usage_rollup_grain_uniq"
  ON "gateway_usage_rollup" (
    "tenant_id",
    "integration_access_key_id",
    "period_type",
    "period_start",
    "source_surface",
    "provider",
    "model"
  );
--> statement-breakpoint

CREATE INDEX IF NOT EXISTS "gateway_usage_rollup_tenant_period_idx"
  ON "gateway_usage_rollup" ("tenant_id", "period_type", "period_start");
--> statement-breakpoint

CREATE INDEX IF NOT EXISTS "gateway_usage_rollup_tenant_key_period_idx"
  ON "gateway_usage_rollup" (
    "tenant_id",
    "integration_access_key_id",
    "period_type",
    "period_start"
  );

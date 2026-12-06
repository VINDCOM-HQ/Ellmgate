CREATE TABLE IF NOT EXISTS "gateway_budget_policy" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "tenant_id" uuid NOT NULL REFERENCES "tenant"("id") ON DELETE CASCADE,
  "integration_access_key_id" uuid REFERENCES "integration_access_key"("id") ON DELETE CASCADE,
  "scope_type" text NOT NULL,
  "provider" varchar(128),
  "model" varchar(256),
  "period_type" text NOT NULL,
  "request_limit" bigint,
  "token_limit" bigint,
  "estimated_cost_limit_micro_cents" bigint,
  "hard_limit_enabled" boolean NOT NULL DEFAULT true,
  "enabled" boolean NOT NULL DEFAULT true,
  "policy_version" text NOT NULL DEFAULT 'budget-hierarchy-v1',
  "created_at" timestamptz NOT NULL DEFAULT now(),
  "updated_at" timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT "gateway_budget_policy_scope_check" CHECK (
    "scope_type" IN ('tenant', 'integration_key')
  ),
  CONSTRAINT "gateway_budget_policy_period_check" CHECK (
    "period_type" IN ('daily', 'monthly')
  ),
  CONSTRAINT "gateway_budget_policy_scope_key_check" CHECK (
    (
      "scope_type" = 'tenant'
      AND "integration_access_key_id" IS NULL
    )
    OR (
      "scope_type" = 'integration_key'
      AND "integration_access_key_id" IS NOT NULL
    )
  ),
  CONSTRAINT "gateway_budget_policy_limit_presence_check" CHECK (
    "request_limit" IS NOT NULL
    OR "token_limit" IS NOT NULL
    OR "estimated_cost_limit_micro_cents" IS NOT NULL
  ),
  CONSTRAINT "gateway_budget_policy_request_limit_check" CHECK (
    "request_limit" IS NULL OR "request_limit" > 0
  ),
  CONSTRAINT "gateway_budget_policy_token_limit_check" CHECK (
    "token_limit" IS NULL OR "token_limit" > 0
  ),
  CONSTRAINT "gateway_budget_policy_cost_limit_check" CHECK (
    "estimated_cost_limit_micro_cents" IS NULL
    OR "estimated_cost_limit_micro_cents" > 0
  ),
  CONSTRAINT "gateway_budget_policy_provider_check" CHECK (
    "provider" IS NULL
    OR (
      char_length(trim("provider")) > 0
      AND char_length("provider") <= 128
      AND "provider" = lower("provider")
      AND "provider" !~ '[^a-z0-9_./:-]'
    )
  ),
  CONSTRAINT "gateway_budget_policy_model_check" CHECK (
    "model" IS NULL
    OR (
      char_length(trim("model")) > 0
      AND char_length("model") <= 256
      AND "model" = lower("model")
      AND "model" !~ '[^a-z0-9_./:-]'
    )
  )
);
--> statement-breakpoint

CREATE UNIQUE INDEX IF NOT EXISTS "gateway_budget_policy_tenant_scope_uniq"
  ON "gateway_budget_policy" (
    "tenant_id",
    "period_type",
    COALESCE("provider", ''),
    COALESCE("model", '')
  )
  WHERE "scope_type" = 'tenant' AND "integration_access_key_id" IS NULL;
--> statement-breakpoint

CREATE UNIQUE INDEX IF NOT EXISTS "gateway_budget_policy_key_scope_uniq"
  ON "gateway_budget_policy" (
    "tenant_id",
    "integration_access_key_id",
    "period_type",
    COALESCE("provider", ''),
    COALESCE("model", '')
  )
  WHERE "scope_type" = 'integration_key' AND "integration_access_key_id" IS NOT NULL;
--> statement-breakpoint

CREATE INDEX IF NOT EXISTS "gateway_budget_policy_tenant_enabled_idx"
  ON "gateway_budget_policy" ("tenant_id", "enabled", "scope_type");
--> statement-breakpoint

CREATE INDEX IF NOT EXISTS "gateway_budget_policy_tenant_key_enabled_idx"
  ON "gateway_budget_policy" ("tenant_id", "integration_access_key_id", "enabled")
  WHERE "integration_access_key_id" IS NOT NULL;

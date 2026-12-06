CREATE TABLE IF NOT EXISTS "gateway_request_log" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "tenant_id" uuid NOT NULL REFERENCES "tenant"("id") ON DELETE CASCADE,
  "request_id" text NOT NULL,
  "trace_id" text,
  "recorded_at" timestamptz NOT NULL,
  "provider" text NOT NULL,
  "model" text NOT NULL,
  "source_surface" text NOT NULL,
  "integration_key_fingerprint" text,
  "integration_key_safe_ref" text,
  "requester_presence" text NOT NULL DEFAULT 'omitted',
  "requester_safe_ref" text,
  "outcome" text NOT NULL,
  "error_class" text NOT NULL,
  "error_code" text,
  "latency_ms" bigint,
  "latency_ms_presence" text NOT NULL,
  "input_tokens" bigint,
  "input_tokens_presence" text NOT NULL,
  "output_tokens" bigint,
  "output_tokens_presence" text NOT NULL,
  "total_tokens" bigint,
  "total_tokens_presence" text NOT NULL,
  "estimated_cost_micro_cents" bigint,
  "estimated_cost_presence" text NOT NULL,
  "cache_hit" boolean,
  "failover_used" boolean,
  "retention_class" text NOT NULL,
  "retention_expires_at" timestamptz NOT NULL,
  "edition" text NOT NULL,
  "redaction_flags" text[] NOT NULL DEFAULT '{}',
  "omission_flags" text[] NOT NULL DEFAULT '{}',
  "schema_version" text NOT NULL,
  "body_present" boolean NOT NULL DEFAULT false,
  "prompt_present" boolean NOT NULL DEFAULT false,
  "completion_present" boolean NOT NULL DEFAULT false,
  "attachments_present" boolean NOT NULL DEFAULT false,
  "tool_args_present" boolean NOT NULL DEFAULT false,
  "provider_secrets_present" boolean NOT NULL DEFAULT false,
  "full_integration_key_present" boolean NOT NULL DEFAULT false,
  "raw_auth_present" boolean NOT NULL DEFAULT false,
  "raw_provider_error_present" boolean NOT NULL DEFAULT false,
  "client_attrs_trusted" boolean NOT NULL DEFAULT false,
  "cross_tenant_aggregate" boolean NOT NULL DEFAULT false,
  "siem_export_allowed" boolean NOT NULL DEFAULT false,
  "long_retention_allowed" boolean NOT NULL DEFAULT false,
  "created_at" timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT "gateway_request_log_tenant_request_uniq" UNIQUE ("tenant_id", "request_id"),
  CONSTRAINT "gateway_request_log_source_surface_check" CHECK (
    "source_surface" IN (
      'gateway_chat',
      'gateway_proxy',
      'integration_key',
      'admin_console',
      'agent',
      'unknown'
    )
  ),
  CONSTRAINT "gateway_request_log_requester_presence_check" CHECK (
    "requester_presence" IN ('present', 'redacted', 'omitted', 'unavailable')
  ),
  CONSTRAINT "gateway_request_log_requester_safe_ref_check" CHECK (
    ("requester_presence" = 'present' AND "requester_safe_ref" IS NOT NULL)
    OR ("requester_presence" <> 'present' AND "requester_safe_ref" IS NULL)
  ),
  CONSTRAINT "gateway_request_log_outcome_check" CHECK (
    "outcome" IN (
      'ok',
      'client_error',
      'provider_error',
      'gateway_error',
      'cancelled',
      'timeout',
      'rate_limited',
      'auth_denied',
      'unknown'
    )
  ),
  CONSTRAINT "gateway_request_log_error_class_check" CHECK (
    "error_class" IN (
      'none',
      'validation',
      'auth',
      'rate_limit',
      'provider',
      'timeout',
      'internal',
      'cancelled',
      'unknown'
    )
  ),
  CONSTRAINT "gateway_request_log_latency_presence_check" CHECK (
    "latency_ms_presence" IN ('present', 'zero', 'unknown', 'unavailable', 'redacted', 'omitted')
  ),
  CONSTRAINT "gateway_request_log_input_tokens_presence_check" CHECK (
    "input_tokens_presence" IN ('present', 'zero', 'unknown', 'unavailable', 'redacted', 'omitted')
  ),
  CONSTRAINT "gateway_request_log_output_tokens_presence_check" CHECK (
    "output_tokens_presence" IN ('present', 'zero', 'unknown', 'unavailable', 'redacted', 'omitted')
  ),
  CONSTRAINT "gateway_request_log_total_tokens_presence_check" CHECK (
    "total_tokens_presence" IN ('present', 'zero', 'unknown', 'unavailable', 'redacted', 'omitted')
  ),
  CONSTRAINT "gateway_request_log_estimated_cost_presence_check" CHECK (
    "estimated_cost_presence" IN ('present', 'zero', 'unknown', 'unavailable', 'redacted', 'omitted')
  ),
  CONSTRAINT "gateway_request_log_retention_class_check" CHECK (
    "retention_class" IN ('ce_capped', 'enterprise_long')
  ),
  CONSTRAINT "gateway_request_log_edition_check" CHECK (
    "edition" IN ('community', 'enterprise')
  ),
  CONSTRAINT "gateway_request_log_community_ce_capped_check" CHECK (
    "edition" <> 'community' OR "retention_class" = 'ce_capped'
  ),
  CONSTRAINT "gateway_request_log_ce_capped_flags_check" CHECK (
    "retention_class" <> 'ce_capped'
    OR ("long_retention_allowed" = false AND "siem_export_allowed" = false)
  ),
  CONSTRAINT "gateway_request_log_body_present_check" CHECK ("body_present" = false),
  CONSTRAINT "gateway_request_log_prompt_present_check" CHECK ("prompt_present" = false),
  CONSTRAINT "gateway_request_log_completion_present_check" CHECK ("completion_present" = false),
  CONSTRAINT "gateway_request_log_attachments_present_check" CHECK ("attachments_present" = false),
  CONSTRAINT "gateway_request_log_tool_args_present_check" CHECK ("tool_args_present" = false),
  CONSTRAINT "gateway_request_log_provider_secrets_present_check" CHECK ("provider_secrets_present" = false),
  CONSTRAINT "gateway_request_log_full_integration_key_present_check" CHECK ("full_integration_key_present" = false),
  CONSTRAINT "gateway_request_log_raw_auth_present_check" CHECK ("raw_auth_present" = false),
  CONSTRAINT "gateway_request_log_raw_provider_error_present_check" CHECK ("raw_provider_error_present" = false),
  CONSTRAINT "gateway_request_log_client_attrs_trusted_check" CHECK ("client_attrs_trusted" = false),
  CONSTRAINT "gateway_request_log_cross_tenant_aggregate_check" CHECK ("cross_tenant_aggregate" = false)
);
--> statement-breakpoint

CREATE INDEX IF NOT EXISTS "gateway_request_log_tenant_time_idx"
  ON "gateway_request_log" ("tenant_id", "recorded_at" DESC);
--> statement-breakpoint

CREATE INDEX IF NOT EXISTS "gateway_request_log_tenant_retention_idx"
  ON "gateway_request_log" ("tenant_id", "retention_expires_at");
--> statement-breakpoint

CREATE INDEX IF NOT EXISTS "gateway_request_log_tenant_provider_model_time_idx"
  ON "gateway_request_log" ("tenant_id", "provider", "model", "recorded_at" DESC);
--> statement-breakpoint

CREATE INDEX IF NOT EXISTS "gateway_request_log_tenant_outcome_time_idx"
  ON "gateway_request_log" ("tenant_id", "outcome", "error_class", "recorded_at" DESC);
--> statement-breakpoint

CREATE INDEX IF NOT EXISTS "gateway_request_log_tenant_igk_fp_time_idx"
  ON "gateway_request_log" ("tenant_id", "integration_key_fingerprint", "recorded_at" DESC);
--> statement-breakpoint

CREATE INDEX IF NOT EXISTS "gateway_request_log_tenant_request_idx"
  ON "gateway_request_log" ("tenant_id", "request_id");
--> statement-breakpoint

CREATE INDEX IF NOT EXISTS "gateway_request_log_tenant_trace_idx"
  ON "gateway_request_log" ("tenant_id", "trace_id");

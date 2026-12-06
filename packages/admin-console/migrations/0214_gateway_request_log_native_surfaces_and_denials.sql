DO $$
BEGIN
  IF to_regclass('public.gateway_request_log') IS NULL THEN
    RETURN;
  END IF;

  IF EXISTS (
    SELECT 1
    FROM pg_constraint c
    WHERE c.conrelid = 'public.gateway_request_log'::regclass
      AND c.conname = 'gateway_request_log_source_surface_check'
      AND c.convalidated
      AND pg_get_constraintdef(c.oid) LIKE '%''gateway_native_chat''%'
      AND pg_get_constraintdef(c.oid) LIKE '%''gateway_native_retry''%'
      AND pg_get_constraintdef(c.oid) LIKE '%''gateway_native_edit''%'
      AND pg_get_constraintdef(c.oid) LIKE '%''gateway_session_summarize''%'
  ) THEN
    RETURN;
  END IF;

  ALTER TABLE "gateway_request_log" DROP CONSTRAINT IF EXISTS "gateway_request_log_source_surface_check";

  ALTER TABLE "gateway_request_log" ADD CONSTRAINT "gateway_request_log_source_surface_check" CHECK (
    "source_surface" IN (
      'gateway_chat',
      'gateway_chat_stream',
      'gateway_responses',
      'gateway_responses_stream',
      'gateway_embeddings',
      'gateway_native_chat',
      'gateway_native_retry',
      'gateway_native_edit',
      'gateway_session_summarize',
      'gateway_proxy',
      'integration_key',
      'admin_console',
      'agent',
      'unknown'
    )
  ) NOT VALID;

  ALTER TABLE "gateway_request_log" VALIDATE CONSTRAINT "gateway_request_log_source_surface_check";
END $$;
--> statement-breakpoint

DO $$
BEGIN
  IF to_regclass('public.gateway_request_log') IS NULL THEN
    RETURN;
  END IF;

  IF EXISTS (
    SELECT 1
    FROM pg_constraint c
    WHERE c.conrelid = 'public.gateway_request_log'::regclass
      AND c.conname = 'gateway_request_log_outcome_check'
      AND c.convalidated
      AND pg_get_constraintdef(c.oid) LIKE '%''policy_denied''%'
  ) THEN
    RETURN;
  END IF;

  ALTER TABLE "gateway_request_log" DROP CONSTRAINT IF EXISTS "gateway_request_log_outcome_check";

  ALTER TABLE "gateway_request_log" ADD CONSTRAINT "gateway_request_log_outcome_check" CHECK (
    "outcome" IN (
      'ok',
      'client_error',
      'provider_error',
      'gateway_error',
      'cancelled',
      'timeout',
      'rate_limited',
      'auth_denied',
      'policy_denied',
      'unknown'
    )
  ) NOT VALID;

  ALTER TABLE "gateway_request_log" VALIDATE CONSTRAINT "gateway_request_log_outcome_check";
END $$;
--> statement-breakpoint

DO $$
BEGIN
  IF to_regclass('public.gateway_request_log') IS NULL THEN
    RETURN;
  END IF;

  IF EXISTS (
    SELECT 1
    FROM pg_constraint c
    WHERE c.conrelid = 'public.gateway_request_log'::regclass
      AND c.conname = 'gateway_request_log_error_class_check'
      AND c.convalidated
      AND pg_get_constraintdef(c.oid) LIKE '%''entitlement''%'
      AND pg_get_constraintdef(c.oid) LIKE '%''capability''%'
      AND pg_get_constraintdef(c.oid) LIKE '%''content_policy''%'
  ) THEN
    RETURN;
  END IF;

  ALTER TABLE "gateway_request_log" DROP CONSTRAINT IF EXISTS "gateway_request_log_error_class_check";

  ALTER TABLE "gateway_request_log" ADD CONSTRAINT "gateway_request_log_error_class_check" CHECK (
    "error_class" IN (
      'none',
      'validation',
      'auth',
      'rate_limit',
      'provider',
      'timeout',
      'internal',
      'cancelled',
      'entitlement',
      'capability',
      'content_policy',
      'unknown'
    )
  ) NOT VALID;

  ALTER TABLE "gateway_request_log" VALIDATE CONSTRAINT "gateway_request_log_error_class_check";
END $$;
--> statement-breakpoint

DO $$
BEGIN
  IF to_regclass('public.gateway_usage_rollup') IS NULL THEN
    RETURN;
  END IF;

  IF EXISTS (
    SELECT 1
    FROM pg_constraint c
    WHERE c.conrelid = 'public.gateway_usage_rollup'::regclass
      AND c.conname = 'gateway_usage_rollup_source_surface_check'
      AND c.convalidated
      AND pg_get_constraintdef(c.oid) LIKE '%''gateway_native_chat''%'
      AND pg_get_constraintdef(c.oid) LIKE '%''gateway_native_retry''%'
      AND pg_get_constraintdef(c.oid) LIKE '%''gateway_native_edit''%'
      AND pg_get_constraintdef(c.oid) LIKE '%''gateway_session_summarize''%'
  ) THEN
    RETURN;
  END IF;

  ALTER TABLE "gateway_usage_rollup" DROP CONSTRAINT IF EXISTS "gateway_usage_rollup_source_surface_check";

  ALTER TABLE "gateway_usage_rollup" ADD CONSTRAINT "gateway_usage_rollup_source_surface_check" CHECK (
    "source_surface" = ''
    OR "source_surface" IN (
      'gateway_chat',
      'gateway_chat_stream',
      'gateway_responses',
      'gateway_responses_stream',
      'gateway_embeddings',
      'gateway_native_chat',
      'gateway_native_retry',
      'gateway_native_edit',
      'gateway_session_summarize'
    )
  ) NOT VALID;

  ALTER TABLE "gateway_usage_rollup" VALIDATE CONSTRAINT "gateway_usage_rollup_source_surface_check";
END $$;

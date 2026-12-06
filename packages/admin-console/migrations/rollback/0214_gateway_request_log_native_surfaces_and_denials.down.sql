DO $$
BEGIN
  IF to_regclass('public.gateway_request_log') IS NULL THEN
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
      'gateway_proxy',
      'integration_key',
      'admin_console',
      'agent',
      'unknown'
    )
  ) NOT VALID;
END $$;
--> statement-breakpoint

DO $$
BEGIN
  IF to_regclass('public.gateway_request_log') IS NULL THEN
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
      'unknown'
    )
  ) NOT VALID;
END $$;
--> statement-breakpoint

DO $$
BEGIN
  IF to_regclass('public.gateway_request_log') IS NULL THEN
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
      'unknown'
    )
  ) NOT VALID;
END $$;
--> statement-breakpoint

DO $$
BEGIN
  IF to_regclass('public.gateway_usage_rollup') IS NULL THEN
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
      'gateway_embeddings'
    )
  ) NOT VALID;
END $$;
--> statement-breakpoint

DELETE FROM "__migrations" WHERE "name" = '0214_gateway_request_log_native_surfaces_and_denials';

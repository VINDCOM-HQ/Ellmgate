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
      AND pg_get_constraintdef(c.oid) LIKE '%''gateway_chat_stream''%'
      AND pg_get_constraintdef(c.oid) LIKE '%''gateway_responses''%'
      AND pg_get_constraintdef(c.oid) LIKE '%''gateway_responses_stream''%'
      AND pg_get_constraintdef(c.oid) LIKE '%''gateway_embeddings''%'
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
  IF to_regclass('public.gateway_usage_rollup') IS NULL THEN
    RETURN;
  END IF;

  IF EXISTS (
    SELECT 1
    FROM pg_constraint c
    WHERE c.conrelid = 'public.gateway_usage_rollup'::regclass
      AND c.conname = 'gateway_usage_rollup_source_surface_check'
      AND c.convalidated
      AND pg_get_constraintdef(c.oid) LIKE '%''gateway_responses_stream''%'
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
      'gateway_embeddings'
    )
  ) NOT VALID;

  ALTER TABLE "gateway_usage_rollup" VALIDATE CONSTRAINT "gateway_usage_rollup_source_surface_check";
END $$;

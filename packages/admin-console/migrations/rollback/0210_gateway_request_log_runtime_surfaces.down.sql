DO $$
BEGIN
  IF to_regclass('public.gateway_request_log') IS NULL THEN
    RETURN;
  END IF;

  ALTER TABLE "gateway_request_log" DROP CONSTRAINT IF EXISTS "gateway_request_log_source_surface_check";

  ALTER TABLE "gateway_request_log" ADD CONSTRAINT "gateway_request_log_source_surface_check" CHECK (
    "source_surface" IN (
      'gateway_chat',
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
      'gateway_embeddings'
    )
  ) NOT VALID;
END $$;
--> statement-breakpoint

DELETE FROM "__migrations" WHERE "name" = '0210_gateway_request_log_runtime_surfaces';

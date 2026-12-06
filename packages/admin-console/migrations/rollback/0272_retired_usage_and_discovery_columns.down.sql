ALTER TABLE "mcp_server" ADD COLUMN IF NOT EXISTS "legacy_discovery_enabled" boolean DEFAULT false NOT NULL;
--> statement-breakpoint

ALTER TABLE "token_usage_event" DROP CONSTRAINT IF EXISTS "token_usage_event_pricing_status_check";
--> statement-breakpoint

ALTER TABLE "token_usage_event" ADD CONSTRAINT "token_usage_event_pricing_status_check"
  CHECK ("pricing_status" IN ('priced', 'free', 'unpriced', 'legacy'));
--> statement-breakpoint

ALTER TABLE "token_usage_event" ALTER COLUMN "pricing_status" SET DEFAULT 'legacy';
--> statement-breakpoint

DELETE FROM "__migrations" WHERE "name" = '0272_retired_usage_and_discovery_columns';

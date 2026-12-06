UPDATE "token_usage_event" SET "pricing_status" = 'unpriced' WHERE "pricing_status" = 'legacy';
--> statement-breakpoint

ALTER TABLE "token_usage_event" ALTER COLUMN "pricing_status" SET DEFAULT 'unpriced';
--> statement-breakpoint

ALTER TABLE "token_usage_event" DROP CONSTRAINT IF EXISTS "token_usage_event_pricing_status_check";
--> statement-breakpoint

ALTER TABLE "token_usage_event" ADD CONSTRAINT "token_usage_event_pricing_status_check"
  CHECK ("pricing_status" IN ('priced', 'free', 'unpriced'));
--> statement-breakpoint

ALTER TABLE "mcp_server" DROP COLUMN IF EXISTS "legacy_discovery_enabled";

ALTER TABLE "token_usage_event" ADD COLUMN IF NOT EXISTS "persona_name" varchar(128);
--> statement-breakpoint
ALTER TABLE "token_usage_event" DROP CONSTRAINT IF EXISTS "token_usage_event_persona_name_check";
--> statement-breakpoint
ALTER TABLE "token_usage_event" ADD CONSTRAINT "token_usage_event_persona_name_check"
  CHECK ("persona_name" IS NULL OR "persona_name" ~ '^[a-z0-9][a-z0-9-]*$') NOT VALID;
--> statement-breakpoint
ALTER TABLE "token_usage_event" VALIDATE CONSTRAINT "token_usage_event_persona_name_check";

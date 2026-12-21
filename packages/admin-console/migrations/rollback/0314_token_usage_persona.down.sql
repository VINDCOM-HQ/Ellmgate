ALTER TABLE "token_usage_event" DROP CONSTRAINT IF EXISTS "token_usage_event_persona_name_check";
--> statement-breakpoint
ALTER TABLE "token_usage_event" DROP COLUMN IF EXISTS "persona_name";
--> statement-breakpoint
DELETE FROM "__migrations" WHERE "name" = '0314_token_usage_persona';

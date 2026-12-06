ALTER TABLE "logging_settings" DROP COLUMN IF EXISTS "debug_until";
--> statement-breakpoint

DELETE FROM "__migrations" WHERE "name" = '0289_logging_debug_until';

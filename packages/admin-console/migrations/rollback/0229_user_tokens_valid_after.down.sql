ALTER TABLE "user" DROP COLUMN IF EXISTS "tokens_valid_after";
--> statement-breakpoint
DELETE FROM "__migrations" WHERE "name" = '0229_user_tokens_valid_after';

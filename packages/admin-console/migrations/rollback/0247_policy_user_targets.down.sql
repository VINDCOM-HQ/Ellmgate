ALTER TABLE "policy" DROP COLUMN IF EXISTS "user_ids";
--> statement-breakpoint

DELETE FROM "__migrations" WHERE "name" = '0247_policy_user_targets';

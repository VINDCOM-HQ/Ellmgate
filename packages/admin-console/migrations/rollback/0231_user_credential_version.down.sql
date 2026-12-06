ALTER TABLE "user" DROP COLUMN IF EXISTS "credential_version";
--> statement-breakpoint
DELETE FROM "__migrations" WHERE "name" = '0231_user_credential_version';

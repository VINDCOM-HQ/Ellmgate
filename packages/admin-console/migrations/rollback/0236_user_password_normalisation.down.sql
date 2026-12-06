ALTER TABLE "user" DROP CONSTRAINT IF EXISTS "user_password_normalisation_check";
--> statement-breakpoint
ALTER TABLE "user" DROP COLUMN IF EXISTS "password_normalisation";
--> statement-breakpoint
DELETE FROM "__migrations" WHERE "name" = '0236_user_password_normalisation';

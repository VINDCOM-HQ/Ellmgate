ALTER TABLE "user" DROP COLUMN IF EXISTS "password_reset_by";
--> statement-breakpoint
ALTER TABLE "user" DROP COLUMN IF EXISTS "password_reset_at";
--> statement-breakpoint
ALTER TABLE "user" DROP COLUMN IF EXISTS "temporary_password_expires_at";
--> statement-breakpoint

DELETE FROM "__migrations" WHERE "name" = '0241_user_temporary_password_expiry';

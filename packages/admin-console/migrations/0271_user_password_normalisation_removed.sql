ALTER TABLE "user" DROP CONSTRAINT IF EXISTS "user_password_normalisation_check";
--> statement-breakpoint

ALTER TABLE "user" DROP COLUMN IF EXISTS "password_normalisation";

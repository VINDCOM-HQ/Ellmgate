ALTER TABLE "user" DROP CONSTRAINT IF EXISTS "user_password_normalisation_check";
--> statement-breakpoint
ALTER TABLE "user" ADD CONSTRAINT "user_password_normalisation_check"
  CHECK ("password_normalisation" IN ('none', 'nfkc', 'nfc'));

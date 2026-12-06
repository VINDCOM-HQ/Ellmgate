UPDATE "user" SET "password_normalisation" = 'none' WHERE "password_normalisation" = 'nfc';
--> statement-breakpoint
ALTER TABLE "user" DROP CONSTRAINT IF EXISTS "user_password_normalisation_check";
--> statement-breakpoint
ALTER TABLE "user" ADD CONSTRAINT "user_password_normalisation_check"
  CHECK ("password_normalisation" IN ('none', 'nfkc'));
--> statement-breakpoint
DELETE FROM "__migrations" WHERE "name" = '0237_user_password_normalisation_nfc';

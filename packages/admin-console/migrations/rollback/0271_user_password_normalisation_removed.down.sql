ALTER TABLE "user" ADD COLUMN IF NOT EXISTS "password_normalisation" varchar(8) NOT NULL DEFAULT 'nfc';
--> statement-breakpoint

ALTER TABLE "user" ALTER COLUMN "password_normalisation" SET DEFAULT 'none';
--> statement-breakpoint

ALTER TABLE "user" DROP CONSTRAINT IF EXISTS "user_password_normalisation_check";
--> statement-breakpoint

ALTER TABLE "user" ADD CONSTRAINT "user_password_normalisation_check"
  CHECK ("password_normalisation" IN ('none', 'nfkc', 'nfc'));
--> statement-breakpoint

DELETE FROM "__migrations" WHERE "name" = '0271_user_password_normalisation_removed';

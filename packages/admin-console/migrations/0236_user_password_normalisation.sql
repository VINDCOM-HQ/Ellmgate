ALTER TABLE "user" ADD COLUMN IF NOT EXISTS "password_normalisation" varchar(8) NOT NULL DEFAULT 'none';
--> statement-breakpoint
DO $mig$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'user_password_normalisation_check') THEN
    ALTER TABLE "user" ADD CONSTRAINT "user_password_normalisation_check"
      CHECK ("password_normalisation" IN ('none', 'nfkc'));
  END IF;
END $mig$;

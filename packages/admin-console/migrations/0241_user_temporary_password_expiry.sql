ALTER TABLE "user" ADD COLUMN IF NOT EXISTS "temporary_password_expires_at" timestamp with time zone;
--> statement-breakpoint
ALTER TABLE "user" ADD COLUMN IF NOT EXISTS "password_reset_at" timestamp with time zone;
--> statement-breakpoint
ALTER TABLE "user" ADD COLUMN IF NOT EXISTS "password_reset_by" varchar(320);
--> statement-breakpoint

UPDATE "user" SET "temporary_password_expires_at" = now() + interval '72 hours' WHERE "must_change_password" AND "temporary_password_expires_at" IS NULL;

ALTER TABLE "user" ADD COLUMN IF NOT EXISTS "auth_source" varchar(20) NOT NULL DEFAULT 'oidc';
--> statement-breakpoint
ALTER TABLE "user" ADD COLUMN IF NOT EXISTS "password_hash" text;

ALTER TABLE "user" ADD COLUMN IF NOT EXISTS "credential_version" integer NOT NULL DEFAULT 0;

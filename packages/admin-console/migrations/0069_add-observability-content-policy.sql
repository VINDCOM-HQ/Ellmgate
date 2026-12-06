ALTER TABLE "security_config" ADD COLUMN IF NOT EXISTS "allow_observability_content_access" boolean NOT NULL DEFAULT false;

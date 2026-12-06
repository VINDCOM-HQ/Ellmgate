ALTER TABLE "mcp_oauth_client" ADD COLUMN IF NOT EXISTS "registration_access_token_enc" text;
--> statement-breakpoint

ALTER TABLE "mcp_oauth_client" ADD COLUMN IF NOT EXISTS "registration_client_uri" varchar(2048);
--> statement-breakpoint

DO $mig$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'mcp_oauth_client_registration_client_uri_https_check'
      AND conrelid = 'public.mcp_oauth_client'::regclass
  ) THEN
    ALTER TABLE "mcp_oauth_client" ADD CONSTRAINT "mcp_oauth_client_registration_client_uri_https_check" CHECK (
      "registration_client_uri" IS NULL OR "registration_client_uri" ~ '^https://'
    );
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'mcp_oauth_client_registration_token_pairing_check'
      AND conrelid = 'public.mcp_oauth_client'::regclass
  ) THEN
    ALTER TABLE "mcp_oauth_client" ADD CONSTRAINT "mcp_oauth_client_registration_token_pairing_check" CHECK (
      "registration_access_token_enc" IS NULL OR "registration_client_uri" IS NOT NULL
    );
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'mcp_oauth_client_registration_management_mode_check'
      AND conrelid = 'public.mcp_oauth_client'::regclass
  ) THEN
    ALTER TABLE "mcp_oauth_client" ADD CONSTRAINT "mcp_oauth_client_registration_management_mode_check" CHECK (
      ("registration_access_token_enc" IS NULL AND "registration_client_uri" IS NULL)
      OR "registration_mode" = 'dcr'
    );
  END IF;
END $mig$;

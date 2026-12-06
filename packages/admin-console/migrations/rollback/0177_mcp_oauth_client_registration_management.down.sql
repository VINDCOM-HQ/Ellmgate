DO $rollback$
BEGIN
  IF EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'mcp_oauth_client_registration_management_mode_check'
      AND conrelid = 'public.mcp_oauth_client'::regclass
  ) THEN
    ALTER TABLE "mcp_oauth_client" DROP CONSTRAINT IF EXISTS "mcp_oauth_client_registration_management_mode_check";
  END IF;

  IF EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'mcp_oauth_client_registration_token_pairing_check'
      AND conrelid = 'public.mcp_oauth_client'::regclass
  ) THEN
    ALTER TABLE "mcp_oauth_client" DROP CONSTRAINT IF EXISTS "mcp_oauth_client_registration_token_pairing_check";
  END IF;

  IF EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'mcp_oauth_client_registration_client_uri_https_check'
      AND conrelid = 'public.mcp_oauth_client'::regclass
  ) THEN
    ALTER TABLE "mcp_oauth_client" DROP CONSTRAINT IF EXISTS "mcp_oauth_client_registration_client_uri_https_check";
  END IF;
END $rollback$;
--> statement-breakpoint

ALTER TABLE "mcp_oauth_client" DROP COLUMN IF EXISTS "registration_client_uri";
--> statement-breakpoint

ALTER TABLE "mcp_oauth_client" DROP COLUMN IF EXISTS "registration_access_token_enc";
--> statement-breakpoint

DELETE FROM "__migrations" WHERE "name" = '0177_mcp_oauth_client_registration_management';

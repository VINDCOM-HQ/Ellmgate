DO $rollback$
BEGIN
  IF EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'mcp_oauth_client_cimd_identity_check'
      AND conrelid = 'public.mcp_oauth_client'::regclass
  ) THEN
    ALTER TABLE "mcp_oauth_client" DROP CONSTRAINT IF EXISTS "mcp_oauth_client_cimd_identity_check";
  END IF;

  IF EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'mcp_oauth_client_identity_present_check'
      AND conrelid = 'public.mcp_oauth_client'::regclass
  ) THEN
    ALTER TABLE "mcp_oauth_client" DROP CONSTRAINT IF EXISTS "mcp_oauth_client_identity_present_check";
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'mcp_oauth_client_id_present_check'
      AND conrelid = 'public.mcp_oauth_client'::regclass
  ) THEN
    ALTER TABLE "mcp_oauth_client" ADD CONSTRAINT "mcp_oauth_client_id_present_check" CHECK (
      char_length(trim("client_id")) > 0
    ) NOT VALID;
  END IF;
END $rollback$;
--> statement-breakpoint

DELETE FROM "__migrations" WHERE "name" = '0176_mcp_oauth_client_dcr_identity';

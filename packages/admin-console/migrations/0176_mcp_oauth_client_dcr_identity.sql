DO $mig$
BEGIN
  IF EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'mcp_oauth_client_id_present_check'
      AND conrelid = 'public.mcp_oauth_client'::regclass
  ) THEN
    ALTER TABLE "mcp_oauth_client" DROP CONSTRAINT "mcp_oauth_client_id_present_check";
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'mcp_oauth_client_identity_present_check'
      AND conrelid = 'public.mcp_oauth_client'::regclass
  ) THEN
    ALTER TABLE "mcp_oauth_client" ADD CONSTRAINT "mcp_oauth_client_identity_present_check" CHECK (
      "registration_mode" = 'dcr' OR char_length(trim("client_id")) > 0
    );
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'mcp_oauth_client_cimd_identity_check'
      AND conrelid = 'public.mcp_oauth_client'::regclass
  ) THEN
    ALTER TABLE "mcp_oauth_client" ADD CONSTRAINT "mcp_oauth_client_cimd_identity_check" CHECK (
      "registration_mode" <> 'cimd' OR "client_id" = "cimd_document_url"
    ) NOT VALID;
  END IF;
END $mig$;

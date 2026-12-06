ALTER TABLE "mcp_server" ADD COLUMN IF NOT EXISTS "tenant_credential_enc" text;
--> statement-breakpoint
ALTER TABLE "mcp_server" ADD COLUMN IF NOT EXISTS "tenant_credential_header" varchar(128) NOT NULL DEFAULT 'Authorization';
--> statement-breakpoint
ALTER TABLE "mcp_server" ADD COLUMN IF NOT EXISTS "tenant_credential_scheme" varchar(32) NOT NULL DEFAULT 'Bearer';
--> statement-breakpoint
ALTER TABLE "mcp_server" ADD COLUMN IF NOT EXISTS "tenant_credential_updated_at" timestamptz;
--> statement-breakpoint
ALTER TABLE "mcp_server" ADD COLUMN IF NOT EXISTS "tenant_credential_updated_by" uuid;
--> statement-breakpoint
DO $$ BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid = 'public.mcp_server'::regclass
      AND conname = 'mcp_server_tenant_credential_updated_by_fk'
  ) THEN
    ALTER TABLE "mcp_server"
      ADD CONSTRAINT "mcp_server_tenant_credential_updated_by_fk"
      FOREIGN KEY ("tenant_credential_updated_by") REFERENCES "user"("id") ON DELETE SET NULL;
  END IF;
END $$;
--> statement-breakpoint
UPDATE "mcp_server"
SET "credential_mode" = 'tenant_shared'
WHERE "tenant_credential_enc" IS NOT NULL
  AND "credential_mode" <> 'tenant_shared';
--> statement-breakpoint
DO $$ BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid = 'public.mcp_server'::regclass
      AND conname = 'mcp_server_tenant_credential_mode_check'
  ) THEN
    ALTER TABLE "mcp_server"
      ADD CONSTRAINT "mcp_server_tenant_credential_mode_check"
      CHECK ("tenant_credential_enc" IS NULL OR "credential_mode" = 'tenant_shared');
  END IF;
END $$;
--> statement-breakpoint
UPDATE "mcp_server"
SET "secrets" = '{}'::jsonb
WHERE "secrets_enc" IS NOT NULL
  AND "secrets" IS NOT NULL
  AND "secrets" <> '{}'::jsonb;
--> statement-breakpoint
UPDATE "mcp_server"
SET "headers" = '{}'::jsonb
WHERE "headers_enc" IS NOT NULL
  AND "headers" IS NOT NULL
  AND "headers" <> '{}'::jsonb;
--> statement-breakpoint
DO $$ BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid = 'public.mcp_server'::regclass
      AND conname = 'mcp_server_no_plaintext_credential_check'
  ) THEN
    ALTER TABLE "mcp_server"
      ADD CONSTRAINT "mcp_server_no_plaintext_credential_check"
      CHECK (
        COALESCE("secrets", '{}'::jsonb) = '{}'::jsonb
        AND COALESCE("headers", '{}'::jsonb) = '{}'::jsonb
      ) NOT VALID;
  END IF;
END $$;

ALTER TABLE "llm_config" ADD COLUMN IF NOT EXISTS "provider_config" jsonb DEFAULT '{}'::jsonb NOT NULL;
--> statement-breakpoint

ALTER TABLE "declarative_plugin" ADD COLUMN IF NOT EXISTS "secrets" jsonb DEFAULT '{}'::jsonb NOT NULL;
--> statement-breakpoint

ALTER TABLE "mcp_server" ADD COLUMN IF NOT EXISTS "secrets" jsonb DEFAULT '{}'::jsonb NOT NULL;
--> statement-breakpoint

ALTER TABLE "mcp_server" ADD COLUMN IF NOT EXISTS "headers" jsonb DEFAULT '{}'::jsonb NOT NULL;
--> statement-breakpoint

ALTER TABLE "mcp_server" DROP CONSTRAINT IF EXISTS "mcp_server_no_plaintext_credential_check";
--> statement-breakpoint

ALTER TABLE "mcp_server" ADD CONSTRAINT "mcp_server_no_plaintext_credential_check"
  CHECK (
    COALESCE("secrets", '{}'::jsonb) = '{}'::jsonb
    AND COALESCE("headers", '{}'::jsonb) = '{}'::jsonb
  ) NOT VALID;
--> statement-breakpoint

DELETE FROM "__migrations" WHERE "name" = '0274_drop_plaintext_secret_columns';

ALTER TABLE "mcp_server" DROP CONSTRAINT IF EXISTS "mcp_server_no_plaintext_credential_check";
--> statement-breakpoint

ALTER TABLE "mcp_server" DROP COLUMN IF EXISTS "secrets";
--> statement-breakpoint

ALTER TABLE "mcp_server" DROP COLUMN IF EXISTS "headers";
--> statement-breakpoint

ALTER TABLE "declarative_plugin" DROP COLUMN IF EXISTS "secrets";
--> statement-breakpoint

ALTER TABLE "llm_config" DROP COLUMN IF EXISTS "provider_config";

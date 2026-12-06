ALTER TABLE "mcp_server" DROP CONSTRAINT IF EXISTS "mcp_server_no_plaintext_credential_check";
--> statement-breakpoint
ALTER TABLE "mcp_server" DROP CONSTRAINT IF EXISTS "mcp_server_tenant_credential_mode_check";
--> statement-breakpoint
ALTER TABLE "mcp_server" DROP CONSTRAINT IF EXISTS "mcp_server_tenant_credential_updated_by_fk";
--> statement-breakpoint
ALTER TABLE "mcp_server" DROP COLUMN IF EXISTS "tenant_credential_updated_by";
--> statement-breakpoint
ALTER TABLE "mcp_server" DROP COLUMN IF EXISTS "tenant_credential_updated_at";
--> statement-breakpoint
ALTER TABLE "mcp_server" DROP COLUMN IF EXISTS "tenant_credential_scheme";
--> statement-breakpoint
ALTER TABLE "mcp_server" DROP COLUMN IF EXISTS "tenant_credential_header";
--> statement-breakpoint
ALTER TABLE "mcp_server" DROP COLUMN IF EXISTS "tenant_credential_enc";
--> statement-breakpoint
DELETE FROM "__migrations" WHERE "name" = '0174_mcp_tenant_shared_credential';

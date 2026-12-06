ALTER TABLE "mcp_authorization_server" ADD COLUMN IF NOT EXISTS "discovery_conformant" boolean NOT NULL DEFAULT true;
--> statement-breakpoint
ALTER TABLE "mcp_authorization_server" ADD COLUMN IF NOT EXISTS "discovery_error" varchar(512);
--> statement-breakpoint

DELETE FROM "__migrations" WHERE "name" = '0251_mcp_authorization_server_drop_conformance';

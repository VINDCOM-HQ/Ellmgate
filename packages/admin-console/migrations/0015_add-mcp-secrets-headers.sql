ALTER TABLE "mcp_server" ADD COLUMN "secrets" jsonb NOT NULL DEFAULT '{}';
ALTER TABLE "mcp_server" ADD COLUMN "headers" jsonb NOT NULL DEFAULT '{}';

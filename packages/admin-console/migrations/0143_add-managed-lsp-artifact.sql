-- Admin-hosted LSP binary packages (air-gap distribution to agents)
CREATE TABLE IF NOT EXISTS "managed_lsp_artifact" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "tenant_id" uuid NOT NULL REFERENCES "tenant"("id") ON DELETE cascade,
  "lsp_id" uuid NOT NULL REFERENCES "managed_lsp"("id") ON DELETE cascade,
  "platform" varchar(16) NOT NULL,
  "arch" varchar(16) NOT NULL,
  "version" varchar(64) NOT NULL,
  "filename" varchar(256) NOT NULL,
  "sha256" char(64) NOT NULL,
  "size_bytes" bigint NOT NULL,
  "entrypoint" jsonb DEFAULT '[]'::jsonb NOT NULL,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "managed_lsp_artifact_tenant_idx" ON "managed_lsp_artifact" ("tenant_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "managed_lsp_artifact_lsp_idx" ON "managed_lsp_artifact" ("lsp_id");
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "managed_lsp_artifact_platform_uniq" ON "managed_lsp_artifact" ("tenant_id","lsp_id","platform","arch");

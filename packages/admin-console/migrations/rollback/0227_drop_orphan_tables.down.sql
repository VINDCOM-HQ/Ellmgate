CREATE TABLE IF NOT EXISTS "managed_lsp" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"name" varchar(128) NOT NULL,
	"command" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"extensions" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"disabled" boolean DEFAULT false NOT NULL,
	"env" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"initialization" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
DO $mig$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'managed_lsp_tenant_id_tenant_id_fk') THEN
    ALTER TABLE "managed_lsp" ADD CONSTRAINT "managed_lsp_tenant_id_tenant_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenant"("id") ON DELETE cascade ON UPDATE no action;
  END IF;
END $mig$;
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "managed_lsp_tenant_idx" ON "managed_lsp" USING btree ("tenant_id");
--> statement-breakpoint
DO $mig$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'managed_lsp_tenant_name_uniq') THEN
    ALTER TABLE "managed_lsp" ADD CONSTRAINT "managed_lsp_tenant_name_uniq" UNIQUE ("tenant_id", "name");
  END IF;
END $mig$;
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "user_provider_credential" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "tenant_id" uuid NOT NULL REFERENCES "tenant"("id") ON DELETE CASCADE,
  "user_id" uuid NOT NULL REFERENCES "user"("id") ON DELETE CASCADE,
  "provider_id" varchar(128) NOT NULL,
  "auth_type" varchar(32) NOT NULL,
  "credential_enc" text NOT NULL,
  "created_at" timestamp with time zone NOT NULL DEFAULT now(),
  "updated_at" timestamp with time zone NOT NULL DEFAULT now()
);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "upc_tenant_user_provider_uniq"
  ON "user_provider_credential" ("tenant_id", "user_id", "provider_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "upc_tenant_user_idx"
  ON "user_provider_credential" ("tenant_id", "user_id");
--> statement-breakpoint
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
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  "active" boolean NOT NULL DEFAULT false
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "managed_lsp_artifact_tenant_idx" ON "managed_lsp_artifact" ("tenant_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "managed_lsp_artifact_lsp_idx" ON "managed_lsp_artifact" ("lsp_id");
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "managed_lsp_artifact_version_uniq"
  ON "managed_lsp_artifact" ("tenant_id", "lsp_id", "platform", "arch", "version");
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "managed_lsp_artifact_active_uniq"
  ON "managed_lsp_artifact" ("tenant_id", "lsp_id", "platform", "arch")
  WHERE "active" = true;
--> statement-breakpoint
DELETE FROM "__migrations" WHERE "name" = '0227_drop_orphan_tables';

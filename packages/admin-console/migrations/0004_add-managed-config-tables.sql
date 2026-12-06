-- managed_config_list: unified table for plugin, instructions, skills entries
CREATE TABLE IF NOT EXISTS "managed_config_list" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"config_key" varchar(32) NOT NULL,
	"entries" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "managed_config_list" ADD CONSTRAINT "managed_config_list_tenant_id_tenant_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenant"("id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "managed_config_list_tenant_idx" ON "managed_config_list" USING btree ("tenant_id");
--> statement-breakpoint
ALTER TABLE "managed_config_list" ADD CONSTRAINT "managed_config_list_tenant_key_uniq" UNIQUE ("tenant_id", "config_key");
--> statement-breakpoint

-- managed_formatter: enterprise-controlled code formatters
CREATE TABLE IF NOT EXISTS "managed_formatter" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"name" varchar(128) NOT NULL,
	"command" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"extensions" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"environment" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"disabled" boolean DEFAULT false NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "managed_formatter" ADD CONSTRAINT "managed_formatter_tenant_id_tenant_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenant"("id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "managed_formatter_tenant_idx" ON "managed_formatter" USING btree ("tenant_id");
--> statement-breakpoint
ALTER TABLE "managed_formatter" ADD CONSTRAINT "managed_formatter_tenant_name_uniq" UNIQUE ("tenant_id", "name");
--> statement-breakpoint

-- managed_lsp: enterprise-controlled LSP servers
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
ALTER TABLE "managed_lsp" ADD CONSTRAINT "managed_lsp_tenant_id_tenant_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenant"("id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "managed_lsp_tenant_idx" ON "managed_lsp" USING btree ("tenant_id");
--> statement-breakpoint
ALTER TABLE "managed_lsp" ADD CONSTRAINT "managed_lsp_tenant_name_uniq" UNIQUE ("tenant_id", "name");
--> statement-breakpoint

-- managed_command: enterprise-controlled slash commands
CREATE TABLE IF NOT EXISTS "managed_command" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"name" varchar(128) NOT NULL,
	"template" text NOT NULL,
	"description" varchar(512),
	"agent" varchar(128),
	"model" varchar(255),
	"subtask" boolean,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "managed_command" ADD CONSTRAINT "managed_command_tenant_id_tenant_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenant"("id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "managed_command_tenant_idx" ON "managed_command" USING btree ("tenant_id");
--> statement-breakpoint
ALTER TABLE "managed_command" ADD CONSTRAINT "managed_command_tenant_name_uniq" UNIQUE ("tenant_id", "name");

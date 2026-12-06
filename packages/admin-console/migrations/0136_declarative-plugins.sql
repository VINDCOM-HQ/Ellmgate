CREATE TABLE IF NOT EXISTS "declarative_plugin" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"name" varchar(128) NOT NULL,
	"description" varchar(512) DEFAULT '' NOT NULL,
	"manifest" jsonb NOT NULL,
	"allowed_hosts" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"secrets" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"secrets_enc" text,
	"enabled" boolean DEFAULT true NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "declarative_plugin_tenant_name_uniq" UNIQUE("tenant_id","name")
);--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "declarative_plugin" ADD CONSTRAINT "declarative_plugin_tenant_id_tenant_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "tenant"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "declarative_plugin_tenant_idx" ON "declarative_plugin" ("tenant_id");

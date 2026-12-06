CREATE TABLE IF NOT EXISTS "devops_config" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "tenant_id" uuid NOT NULL,
  "enabled" boolean NOT NULL DEFAULT false,
  "command_name" varchar(100) NOT NULL DEFAULT 'devops-setup',
  "required_files" jsonb NOT NULL DEFAULT '[]'::jsonb,
  "workflow_rules" jsonb NOT NULL DEFAULT '[]'::jsonb,
  "created_at" timestamp with time zone NOT NULL DEFAULT now(),
  "updated_at" timestamp with time zone NOT NULL DEFAULT now(),
  CONSTRAINT "devops_config_tenant_id_unique" UNIQUE("tenant_id")
);

DO $$ BEGIN
  ALTER TABLE "devops_config" ADD CONSTRAINT "devops_config_tenant_id_tenant_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenant"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION
  WHEN duplicate_object THEN null;
END $$;

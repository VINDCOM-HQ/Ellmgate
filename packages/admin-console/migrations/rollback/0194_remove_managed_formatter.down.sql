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

DO $mig$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'managed_formatter_tenant_id_tenant_id_fk') THEN
    ALTER TABLE "managed_formatter" ADD CONSTRAINT "managed_formatter_tenant_id_tenant_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenant"("id") ON DELETE cascade ON UPDATE no action;
  END IF;
END $mig$;
--> statement-breakpoint

CREATE INDEX IF NOT EXISTS "managed_formatter_tenant_idx" ON "managed_formatter" USING btree ("tenant_id");
--> statement-breakpoint

DO $mig$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'managed_formatter_tenant_name_uniq') THEN
    ALTER TABLE "managed_formatter" ADD CONSTRAINT "managed_formatter_tenant_name_uniq" UNIQUE ("tenant_id", "name");
  END IF;
END $mig$;
--> statement-breakpoint

DELETE FROM "__migrations" WHERE "name" = '0194_remove_managed_formatter';

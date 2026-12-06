CREATE TABLE IF NOT EXISTS "agent_persona" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"name" varchar(128) NOT NULL,
	"description" varchar(1024),
	"mode" varchar(32) DEFAULT 'subagent' NOT NULL,
	"prompt" text NOT NULL,
	"color" varchar(7),
	"hidden" boolean DEFAULT false NOT NULL,
	"permission" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"enabled" boolean DEFAULT true NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "agent_persona" ADD CONSTRAINT "agent_persona_tenant_id_tenant_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenant"("id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "agent_persona_tenant_idx" ON "agent_persona" USING btree ("tenant_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "agent_persona_tenant_name_idx" ON "agent_persona" USING btree ("tenant_id","name");

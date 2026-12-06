ALTER TABLE "shadow_ai_finding" ADD COLUMN IF NOT EXISTS "enrollment_id" uuid;
--> statement-breakpoint
ALTER TABLE "shadow_ai_finding" ADD COLUMN IF NOT EXISTS "catalogue_version" varchar(32);
--> statement-breakpoint
ALTER TABLE "shadow_ai_finding" ADD COLUMN IF NOT EXISTS "sources" jsonb NOT NULL DEFAULT '[]'::jsonb;
--> statement-breakpoint
ALTER TABLE "shadow_ai_finding" ADD COLUMN IF NOT EXISTS "truncated" boolean NOT NULL DEFAULT false;

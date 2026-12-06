ALTER TABLE "shadow_ai_finding" DROP COLUMN IF EXISTS "truncated";
--> statement-breakpoint
ALTER TABLE "shadow_ai_finding" DROP COLUMN IF EXISTS "sources";
--> statement-breakpoint
ALTER TABLE "shadow_ai_finding" DROP COLUMN IF EXISTS "catalogue_version";
--> statement-breakpoint
ALTER TABLE "shadow_ai_finding" DROP COLUMN IF EXISTS "enrollment_id";
--> statement-breakpoint

DELETE FROM "__migrations" WHERE "name" = '0278_shadow_ai_inventory';

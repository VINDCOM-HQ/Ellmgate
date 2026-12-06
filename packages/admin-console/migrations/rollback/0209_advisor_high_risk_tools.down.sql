ALTER TABLE "advisor_config" DROP COLUMN IF EXISTS "high_risk_tools";
--> statement-breakpoint
DELETE FROM "__migrations" WHERE "name" = '0209_advisor_high_risk_tools';

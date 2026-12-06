ALTER TABLE "integration_access_key" DROP COLUMN IF EXISTS "plant_canary_tokens";
--> statement-breakpoint

DELETE FROM "__migrations" WHERE "name" = '0280_integration_access_key_plant_canary_tokens';

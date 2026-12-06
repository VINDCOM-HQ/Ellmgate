ALTER TABLE "agent_registration" DROP COLUMN IF EXISTS "engine_version";
--> statement-breakpoint

DELETE FROM "__migrations" WHERE "name" = '0248_agent_registration_engine_version';

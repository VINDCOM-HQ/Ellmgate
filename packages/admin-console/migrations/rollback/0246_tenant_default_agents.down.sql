ALTER TABLE "tenant" DROP COLUMN IF EXISTS "default_agents";
--> statement-breakpoint

DELETE FROM "__migrations" WHERE "name" = '0246_tenant_default_agents';

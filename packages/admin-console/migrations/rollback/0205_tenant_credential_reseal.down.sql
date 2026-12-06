DROP TABLE IF EXISTS "app_data_migration";
--> statement-breakpoint
DELETE FROM "__migrations" WHERE "name" = '0205_tenant_credential_reseal';

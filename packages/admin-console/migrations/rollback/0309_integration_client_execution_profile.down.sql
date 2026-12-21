ALTER TABLE "integration_access_key" NO FORCE ROW LEVEL SECURITY;
UPDATE "integration_access_key" SET "client_tools_enabled" = false WHERE "client_execution_profile" <> 'standard';
ALTER TABLE "integration_access_key" FORCE ROW LEVEL SECURITY;
ALTER TABLE "integration_access_key" DROP COLUMN "client_execution_profile";

DELETE FROM "__migrations" WHERE "name" = '0309_integration_client_execution_profile';

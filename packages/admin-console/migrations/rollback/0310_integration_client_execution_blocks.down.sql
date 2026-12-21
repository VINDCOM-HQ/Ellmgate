ALTER TABLE "integration_access_key" DROP CONSTRAINT "integration_client_execution_profile_valid";
ALTER TABLE "integration_access_key" NO FORCE ROW LEVEL SECURITY;
UPDATE "integration_access_key" SET "client_tools_enabled" = false, "client_execution_profile" = 'standard' WHERE "client_execution_profile" <> 'standard';
ALTER TABLE "integration_access_key" FORCE ROW LEVEL SECURITY;
ALTER TABLE "integration_access_key" ADD CONSTRAINT "integration_client_execution_profile_valid"
  CHECK ("client_execution_profile" IN ('standard', 'opencode-read-v1'));

DELETE FROM "__migrations" WHERE "name" = '0310_integration_client_execution_blocks';

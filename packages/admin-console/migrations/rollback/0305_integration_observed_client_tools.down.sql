DROP TABLE IF EXISTS "integration_observed_client_tool";
DROP INDEX IF EXISTS "integration_access_key_tenant_key_uidx";

DELETE FROM "__migrations" WHERE "name" = '0305_integration_observed_client_tools';

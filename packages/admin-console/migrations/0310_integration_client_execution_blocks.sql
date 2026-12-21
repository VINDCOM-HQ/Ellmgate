ALTER TABLE "integration_access_key" DROP CONSTRAINT "integration_client_execution_profile_valid";
ALTER TABLE "integration_access_key" ADD CONSTRAINT "integration_client_execution_profile_valid"
  CHECK ("client_execution_profile" IN ('standard', 'block-shell-v1', 'block-code-v1', 'block-shell-code-v1'));

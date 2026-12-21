ALTER TABLE "integration_access_key"
  ADD COLUMN "client_execution_profile" text NOT NULL DEFAULT 'standard'
  CONSTRAINT "integration_client_execution_profile_valid"
  CHECK ("client_execution_profile" IN ('standard', 'opencode-read-v1'));

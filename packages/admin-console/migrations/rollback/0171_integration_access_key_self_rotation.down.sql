ALTER TABLE "integration_access_key"
  DROP CONSTRAINT IF EXISTS "integration_access_key_rotation_interval_check";

ALTER TABLE "integration_access_key"
  DROP COLUMN IF EXISTS "self_rotation_enabled",
  DROP COLUMN IF EXISTS "rotation_interval_hours";

DELETE FROM "__migrations" WHERE "name" = '0171_integration_access_key_self_rotation';

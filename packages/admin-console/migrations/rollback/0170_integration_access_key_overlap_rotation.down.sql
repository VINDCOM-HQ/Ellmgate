ALTER TABLE "integration_access_key"
  DROP CONSTRAINT IF EXISTS "integration_access_key_previous_token_pair_check";

ALTER TABLE "integration_access_key"
  DROP COLUMN IF EXISTS "previous_token_hash",
  DROP COLUMN IF EXISTS "previous_token_expires_at";

DELETE FROM "__migrations" WHERE "name" = '0170_integration_access_key_overlap_rotation';

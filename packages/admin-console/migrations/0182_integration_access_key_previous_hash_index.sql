CREATE INDEX IF NOT EXISTS "integration_access_key_previous_hash_idx"
  ON "integration_access_key" ("previous_token_hash")
  WHERE "previous_token_hash" IS NOT NULL;

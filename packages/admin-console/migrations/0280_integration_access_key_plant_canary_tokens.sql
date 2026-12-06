ALTER TABLE "integration_access_key"
  ADD COLUMN IF NOT EXISTS "plant_canary_tokens" boolean NOT NULL DEFAULT true;

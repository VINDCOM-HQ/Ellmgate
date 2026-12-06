ALTER TABLE "web_search_policy"
  ADD COLUMN IF NOT EXISTS "allow_local_services" boolean NOT NULL DEFAULT true;

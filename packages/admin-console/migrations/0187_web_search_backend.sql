ALTER TABLE "web_search_policy"
  ADD COLUMN IF NOT EXISTS "search_backend" varchar(20) NOT NULL DEFAULT 'native';

ALTER TABLE "web_search_policy"
  ADD COLUMN IF NOT EXISTS "searxng_url" text;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'web_search_policy_search_backend_check'
  ) THEN
    ALTER TABLE "web_search_policy"
      ADD CONSTRAINT "web_search_policy_search_backend_check"
      CHECK ("search_backend" IN ('native', 'searxng'));
  END IF;
END $$;

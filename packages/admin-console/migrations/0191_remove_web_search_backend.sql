ALTER TABLE "web_search_policy"
  DROP CONSTRAINT IF EXISTS "web_search_policy_search_backend_check";

ALTER TABLE "web_search_policy"
  DROP COLUMN IF EXISTS "search_backend";

ALTER TABLE "web_search_policy"
  DROP COLUMN IF EXISTS "searxng_url";

ALTER TABLE "web_access_event" ADD COLUMN "category_id" text;
--> statement-breakpoint

ALTER TABLE "web_access_event" ADD COLUMN "client_reported" boolean DEFAULT false NOT NULL;
--> statement-breakpoint

UPDATE "web_access_event" SET "client_reported" = true, "detail" = NULL WHERE "detail" = 'client_reported';
--> statement-breakpoint

UPDATE "web_access_event"
SET "client_reported" = true, "detail" = substr("detail", length('client_reported:') + 1)
WHERE "detail" LIKE 'client\_reported:%';
--> statement-breakpoint

UPDATE "web_access_event"
SET "category_id" = substr("detail", length('category:') + 1), "detail" = 'category'
WHERE "detail" LIKE 'category:%';
--> statement-breakpoint

UPDATE "web_access_event" SET "detail" = NULL, "category_id" = NULL
WHERE "detail" IS NOT NULL AND "detail" NOT IN (
  'policy',
  'category',
  'threat_feed',
  'unrecognised_host',
  'categories_unavailable',
  'threat_feed_unavailable',
  'dlp',
  'secret_detected',
  'observe_mode',
  'private_address',
  'fetch_failed',
  'index_unavailable',
  'rate_limited',
  'internal_error',
  'invalid_request',
  'too_many_urls',
  'arguments_too_deep',
  'unparseable_url'
);
--> statement-breakpoint

UPDATE "web_access_event" SET "category_id" = NULL
WHERE "category_id" IS NOT NULL AND ("detail" IS DISTINCT FROM 'category' OR "category_id" !~ '^[a-z-]{1,40}$');
--> statement-breakpoint

UPDATE "web_access_event" SET "detail" = NULL WHERE "detail" = 'category' AND "category_id" IS NULL;
--> statement-breakpoint

ALTER TABLE "web_access_event" ADD CONSTRAINT "web_access_event_detail_check" CHECK (
  "detail" IS NULL OR "detail" IN (
    'policy',
    'category',
    'threat_feed',
    'unrecognised_host',
    'categories_unavailable',
    'threat_feed_unavailable',
    'dlp',
    'secret_detected',
    'observe_mode',
    'private_address',
    'fetch_failed',
    'index_unavailable',
    'rate_limited',
    'internal_error',
    'invalid_request',
    'too_many_urls',
    'arguments_too_deep',
    'unparseable_url'
  )
);
--> statement-breakpoint

ALTER TABLE "web_access_event" ADD CONSTRAINT "web_access_event_category_id_check" CHECK (
  ("detail" = 'category') = ("category_id" IS NOT NULL) AND ("category_id" IS NULL OR "category_id" ~ '^[a-z-]{1,40}$')
);

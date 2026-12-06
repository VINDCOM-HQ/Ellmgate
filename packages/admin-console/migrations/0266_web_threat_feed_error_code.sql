UPDATE "web_threat_feed" SET "last_error" = NULL;
--> statement-breakpoint

ALTER TABLE "web_threat_feed" RENAME COLUMN "last_error" TO "last_error_code";
--> statement-breakpoint

ALTER TABLE "web_threat_feed" ADD CONSTRAINT "web_threat_feed_last_error_code_check" CHECK (
  "last_error_code" IS NULL OR "last_error_code" IN (
    'invalid_url',
    'blocked_address',
    'http_status',
    'content_type',
    'too_large',
    'timeout',
    'network',
    'too_many_entries',
    'empty_feed',
    'settings_changed',
    'fetch_conflict',
    'processing_failed',
    'combined_too_large',
    'no_pending',
    'activation_failed'
  )
);

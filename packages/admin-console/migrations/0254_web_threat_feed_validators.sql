ALTER TABLE "web_threat_feed" ADD COLUMN IF NOT EXISTS "last_etag" varchar(512);
--> statement-breakpoint

ALTER TABLE "web_threat_feed" ADD COLUMN IF NOT EXISTS "last_modified" varchar(64);

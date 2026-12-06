ALTER TABLE "web_threat_feed" DROP COLUMN IF EXISTS "last_modified";
--> statement-breakpoint

ALTER TABLE "web_threat_feed" DROP COLUMN IF EXISTS "last_etag";
--> statement-breakpoint

DELETE FROM "__migrations" WHERE "name" = '0254_web_threat_feed_validators';

DROP TABLE IF EXISTS "web_threat_feed_pack";
--> statement-breakpoint

DROP TABLE IF EXISTS "web_threat_feed";
--> statement-breakpoint

DELETE FROM "__migrations" WHERE "name" = '0192_web_threat_feeds';

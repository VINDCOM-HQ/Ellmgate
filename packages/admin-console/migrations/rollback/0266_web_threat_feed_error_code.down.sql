ALTER TABLE "web_threat_feed" DROP CONSTRAINT IF EXISTS "web_threat_feed_last_error_code_check";
--> statement-breakpoint

ALTER TABLE "web_threat_feed" RENAME COLUMN "last_error_code" TO "last_error";
--> statement-breakpoint

DELETE FROM "__migrations" WHERE "name" = '0266_web_threat_feed_error_code';

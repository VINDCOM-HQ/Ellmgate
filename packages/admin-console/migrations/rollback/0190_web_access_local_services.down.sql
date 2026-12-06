ALTER TABLE "web_search_policy" DROP COLUMN IF EXISTS "allow_local_services";
--> statement-breakpoint

DELETE FROM "__migrations" WHERE "name" = '0190_web_access_local_services';

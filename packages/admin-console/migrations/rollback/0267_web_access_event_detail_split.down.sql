ALTER TABLE "web_access_event" DROP CONSTRAINT IF EXISTS "web_access_event_category_id_check";
--> statement-breakpoint

ALTER TABLE "web_access_event" DROP CONSTRAINT IF EXISTS "web_access_event_detail_check";
--> statement-breakpoint

UPDATE "web_access_event" SET "detail" = 'category:' || "category_id" WHERE "detail" = 'category' AND "category_id" IS NOT NULL;
--> statement-breakpoint

UPDATE "web_access_event" SET "detail" = 'client_reported:' || "detail" WHERE "client_reported" AND "detail" IS NOT NULL;
--> statement-breakpoint

UPDATE "web_access_event" SET "detail" = 'client_reported' WHERE "client_reported" AND "detail" IS NULL;
--> statement-breakpoint

ALTER TABLE "web_access_event" DROP COLUMN "client_reported";
--> statement-breakpoint

ALTER TABLE "web_access_event" DROP COLUMN "category_id";
--> statement-breakpoint

DELETE FROM "__migrations" WHERE "name" = '0267_web_access_event_detail_split';

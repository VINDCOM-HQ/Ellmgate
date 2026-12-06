ALTER TABLE "models_dev_catalog" DROP COLUMN IF EXISTS "etag";
--> statement-breakpoint

DELETE FROM "__migrations" WHERE "name" = '0252_models_dev_catalog_etag';

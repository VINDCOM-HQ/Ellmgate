ALTER TABLE "update_dismissed" DROP CONSTRAINT IF EXISTS "update_dismissed_component_check";
--> statement-breakpoint

UPDATE "update_dismissed" SET "component" = 'admin-console' WHERE "component" = 'admin_console';
--> statement-breakpoint

DELETE FROM "__migrations" WHERE "name" = '0268_update_dismissed_component_snake_case';

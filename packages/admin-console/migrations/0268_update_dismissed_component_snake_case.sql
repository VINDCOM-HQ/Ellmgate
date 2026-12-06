UPDATE "update_dismissed" SET "component" = 'admin_console' WHERE "component" = 'admin-console';
--> statement-breakpoint

ALTER TABLE "update_dismissed" DROP CONSTRAINT IF EXISTS "update_dismissed_component_check";
--> statement-breakpoint

ALTER TABLE "update_dismissed" ADD CONSTRAINT "update_dismissed_component_check" CHECK ("component" IN ('tui', 'admin_console'));

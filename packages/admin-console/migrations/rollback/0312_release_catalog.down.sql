DROP TABLE IF EXISTS "release_catalog";

DELETE FROM "update_dismissed" WHERE "component" IN ('gateway', 'web_ui') OR length("version") > 32;
ALTER TABLE "update_dismissed" DROP CONSTRAINT IF EXISTS "update_dismissed_component_check";
ALTER TABLE "update_dismissed" ADD CONSTRAINT "update_dismissed_component_check"
  CHECK ("component" IN ('tui', 'admin_console'));
ALTER TABLE "update_dismissed" ALTER COLUMN "version" TYPE varchar(32);

DELETE FROM "__migrations" WHERE "name" = '0312_release_catalog';

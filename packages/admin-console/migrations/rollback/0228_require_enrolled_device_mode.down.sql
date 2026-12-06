DROP TRIGGER IF EXISTS "tenant_require_enrolled_device_mode_sync" ON "tenant";
--> statement-breakpoint
DROP FUNCTION IF EXISTS "tenant_require_enrolled_device_mode_sync"();
--> statement-breakpoint
ALTER TABLE "tenant" DROP CONSTRAINT IF EXISTS "tenant_require_enrolled_device_mode_check";
--> statement-breakpoint
ALTER TABLE "tenant" DROP COLUMN IF EXISTS "require_enrolled_device_mode";
--> statement-breakpoint
DELETE FROM "__migration_marker" WHERE "marker" = '0228_require_enrolled_device_mode';
--> statement-breakpoint
DELETE FROM "__migrations" WHERE "name" = '0228_require_enrolled_device_mode';

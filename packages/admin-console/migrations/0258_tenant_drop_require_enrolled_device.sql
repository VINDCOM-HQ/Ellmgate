DROP TRIGGER IF EXISTS "tenant_require_enrolled_device_mode_sync" ON "tenant";
--> statement-breakpoint

DROP FUNCTION IF EXISTS "tenant_require_enrolled_device_mode_sync"();
--> statement-breakpoint

ALTER TABLE "tenant" DROP CONSTRAINT IF EXISTS "tenant_require_enrolled_device_mode_check";
--> statement-breakpoint

ALTER TABLE "tenant" DROP COLUMN IF EXISTS "require_enrolled_device";
--> statement-breakpoint

ALTER TABLE "tenant" ADD CONSTRAINT "tenant_require_enrolled_device_mode_check" CHECK (
  "require_enrolled_device_mode" IN ('off', 'report', 'enforce')
);

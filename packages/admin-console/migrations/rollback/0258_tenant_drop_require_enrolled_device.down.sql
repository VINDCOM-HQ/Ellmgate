ALTER TABLE "tenant" DROP CONSTRAINT IF EXISTS "tenant_require_enrolled_device_mode_check";
--> statement-breakpoint

ALTER TABLE "tenant" ADD COLUMN IF NOT EXISTS "require_enrolled_device" boolean NOT NULL DEFAULT false;
--> statement-breakpoint

UPDATE "tenant" SET "require_enrolled_device" = ("require_enrolled_device_mode" = 'enforce');
--> statement-breakpoint

ALTER TABLE "tenant" ADD CONSTRAINT "tenant_require_enrolled_device_mode_check" CHECK (
  "require_enrolled_device_mode" IN ('off', 'report', 'enforce')
  AND "require_enrolled_device" = ("require_enrolled_device_mode" = 'enforce')
);
--> statement-breakpoint

CREATE OR REPLACE FUNCTION "tenant_require_enrolled_device_mode_sync"() RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, public
AS $fn$
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW."require_enrolled_device" AND NEW."require_enrolled_device_mode" = 'off' THEN
      NEW."require_enrolled_device_mode" := 'enforce';
    ELSE
      NEW."require_enrolled_device" := NEW."require_enrolled_device_mode" = 'enforce';
    END IF;
    RETURN NEW;
  END IF;
  IF NEW."require_enrolled_device_mode" IS DISTINCT FROM OLD."require_enrolled_device_mode"
     AND NEW."require_enrolled_device" IS NOT DISTINCT FROM OLD."require_enrolled_device" THEN
    NEW."require_enrolled_device" := NEW."require_enrolled_device_mode" = 'enforce';
  ELSIF NEW."require_enrolled_device" IS DISTINCT FROM OLD."require_enrolled_device"
     AND NEW."require_enrolled_device_mode" IS NOT DISTINCT FROM OLD."require_enrolled_device_mode" THEN
    NEW."require_enrolled_device_mode" := CASE WHEN NEW."require_enrolled_device" THEN 'enforce' ELSE 'off' END;
  END IF;
  RETURN NEW;
END
$fn$;
--> statement-breakpoint

CREATE TRIGGER "tenant_require_enrolled_device_mode_sync"
BEFORE INSERT OR UPDATE OF "require_enrolled_device", "require_enrolled_device_mode" ON "tenant"
FOR EACH ROW EXECUTE FUNCTION "tenant_require_enrolled_device_mode_sync"();
--> statement-breakpoint

DELETE FROM "__migrations" WHERE "name" = '0258_tenant_drop_require_enrolled_device';

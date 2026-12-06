CREATE TABLE IF NOT EXISTS "__migration_marker" (
  "marker" text PRIMARY KEY,
  "applied_at" timestamptz NOT NULL DEFAULT now()
);
--> statement-breakpoint
DO $mig$
BEGIN
  IF EXISTS (SELECT 1 FROM "__migration_marker" WHERE "marker" = '0228_require_enrolled_device_mode') THEN
    RETURN;
  END IF;

  ALTER TABLE "tenant" ADD COLUMN IF NOT EXISTS "require_enrolled_device_mode" varchar(16);
  UPDATE "tenant"
  SET "require_enrolled_device_mode" = CASE WHEN "require_enrolled_device" THEN 'enforce' ELSE 'off' END
  WHERE "require_enrolled_device_mode" IS NULL;
  ALTER TABLE "tenant" ALTER COLUMN "require_enrolled_device_mode" SET DEFAULT 'off';
  ALTER TABLE "tenant" ALTER COLUMN "require_enrolled_device_mode" SET NOT NULL;

  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'tenant_require_enrolled_device_mode_check') THEN
    ALTER TABLE "tenant" ADD CONSTRAINT "tenant_require_enrolled_device_mode_check" CHECK (
      "require_enrolled_device_mode" IN ('off', 'report', 'enforce')
      AND "require_enrolled_device" = ("require_enrolled_device_mode" = 'enforce')
    );
  END IF;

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

  IF NOT EXISTS (
    SELECT 1 FROM pg_trigger
    WHERE tgrelid = 'public.tenant'::regclass AND tgname = 'tenant_require_enrolled_device_mode_sync'
  ) THEN
    CREATE TRIGGER "tenant_require_enrolled_device_mode_sync"
    BEFORE INSERT OR UPDATE OF "require_enrolled_device", "require_enrolled_device_mode" ON "tenant"
    FOR EACH ROW EXECUTE FUNCTION "tenant_require_enrolled_device_mode_sync"();
  END IF;

  INSERT INTO "__migration_marker" ("marker") VALUES ('0228_require_enrolled_device_mode');
END $mig$;

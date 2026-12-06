DO $mig$
BEGIN
  IF EXISTS (SELECT 1 FROM "tenant_data_key_version" WHERE "version" > 1)
    OR EXISTS (SELECT 1 FROM "tenant_data_key" WHERE "active_version" <> 1 OR "wrapped_dek" LIKE 'retired:%') THEN
    RAISE EXCEPTION 'tenant data key ring rollback refused: a data key rotation has happened, so ciphertext under later key versions would become unreadable';
  END IF;
END
$mig$;
--> statement-breakpoint

DROP TABLE IF EXISTS "tenant_data_key_rotation";
--> statement-breakpoint

DROP TABLE IF EXISTS "tenant_data_key_version";
--> statement-breakpoint

ALTER TABLE "tenant_data_key" DROP CONSTRAINT IF EXISTS "tenant_data_key_active_version_check";
--> statement-breakpoint

ALTER TABLE "tenant_data_key" DROP COLUMN IF EXISTS "active_version";
--> statement-breakpoint

DELETE FROM "__migrations" WHERE "name" = '0282_tenant_data_key_ring';

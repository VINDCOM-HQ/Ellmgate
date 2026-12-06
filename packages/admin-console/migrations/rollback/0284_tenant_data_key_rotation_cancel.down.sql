DO $mig$
BEGIN
  IF EXISTS (SELECT 1 FROM "tenant_data_key_rotation" WHERE "status" = 'cancelled') THEN
    RAISE EXCEPTION 'data key rotation cancel rollback refused: a cancelled rotation is recorded and the earlier schema cannot represent it';
  END IF;
END
$mig$;
--> statement-breakpoint

ALTER TABLE "tenant_data_key_rotation" DROP CONSTRAINT IF EXISTS "tenant_data_key_rotation_values_check";
--> statement-breakpoint

ALTER TABLE "tenant_data_key_rotation" ADD CONSTRAINT "tenant_data_key_rotation_values_check" CHECK (
  "status" IN ('running', 'completed')
  AND "from_version" >= 1
  AND "to_version" > "from_version"
  AND "to_version" <= 999999
  AND "resealed_count" >= 0
  AND "remaining_count" >= 0
  AND "unreadable_count" >= 0
  AND ("blocked_reason" IS NULL OR "blocked_reason" ~ '^[a-z_]{1,64}$')
  AND jsonb_typeof("progress") = 'object'
  AND (("status" = 'completed') = ("completed_at" IS NOT NULL))
  AND ("status" = 'running' OR "lease_owner" IS NULL)
);
--> statement-breakpoint

ALTER TABLE "tenant_data_key_rotation" DROP COLUMN IF EXISTS "cancelled_by";
--> statement-breakpoint

ALTER TABLE "tenant_data_key_rotation" DROP COLUMN IF EXISTS "cancelled_at";
--> statement-breakpoint

DELETE FROM "__migrations" WHERE "name" = '0284_tenant_data_key_rotation_cancel';

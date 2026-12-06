ALTER TABLE "tenant_data_key_rotation" ADD COLUMN IF NOT EXISTS "cancelled_at" timestamptz;
--> statement-breakpoint

ALTER TABLE "tenant_data_key_rotation" ADD COLUMN IF NOT EXISTS "cancelled_by" uuid;
--> statement-breakpoint

ALTER TABLE "tenant_data_key_rotation" DROP CONSTRAINT IF EXISTS "tenant_data_key_rotation_values_check";
--> statement-breakpoint

ALTER TABLE "tenant_data_key_rotation" ADD CONSTRAINT "tenant_data_key_rotation_values_check" CHECK (
  "status" IN ('running', 'completed', 'cancelled')
  AND "from_version" >= 1
  AND "to_version" > "from_version"
  AND "to_version" <= 999999
  AND "resealed_count" >= 0
  AND "remaining_count" >= 0
  AND "unreadable_count" >= 0
  AND ("blocked_reason" IS NULL OR "blocked_reason" ~ '^[a-z_]{1,64}$')
  AND jsonb_typeof("progress") = 'object'
  AND (("status" = 'completed') = ("completed_at" IS NOT NULL))
  AND (("status" = 'cancelled') = ("cancelled_at" IS NOT NULL))
  AND ("status" = 'cancelled' OR "cancelled_by" IS NULL)
  AND ("status" = 'running' OR "lease_owner" IS NULL)
);

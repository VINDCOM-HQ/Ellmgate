ALTER TABLE "tenant_data_key" ADD COLUMN IF NOT EXISTS "active_version" integer NOT NULL DEFAULT 1;
--> statement-breakpoint

CREATE TABLE IF NOT EXISTS "tenant_data_key_version" (
  "tenant_id" uuid NOT NULL REFERENCES "tenant"("id") ON DELETE CASCADE,
  "version" integer NOT NULL,
  "provider" text NOT NULL,
  "wrapped_dek" text,
  "state" varchar(16) NOT NULL,
  "created_at" timestamptz NOT NULL DEFAULT now(),
  "retired_at" timestamptz,
  CONSTRAINT "tenant_data_key_version_tenant_id_version_pk" PRIMARY KEY ("tenant_id", "version"),
  CONSTRAINT "tenant_data_key_version_values_check" CHECK (
    "version" BETWEEN 1 AND 999999
    AND "state" IN ('active', 'retiring', 'retired')
    AND (("state" = 'retired') = ("wrapped_dek" IS NULL))
    AND (("state" = 'retired') = ("retired_at" IS NOT NULL))
  )
);
--> statement-breakpoint

CREATE UNIQUE INDEX IF NOT EXISTS "tenant_data_key_version_active_idx"
  ON "tenant_data_key_version" ("tenant_id")
  WHERE "state" = 'active';
--> statement-breakpoint

INSERT INTO "tenant_data_key_version" ("tenant_id", "version", "provider", "wrapped_dek", "state", "created_at")
SELECT "tenant_id", 1, "provider", "wrapped_dek", 'active', "created_at"
FROM "tenant_data_key"
WHERE "wrapped_dek" IS NOT NULL
ON CONFLICT DO NOTHING;
--> statement-breakpoint

DO $mig$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'tenant_data_key_active_version_check') THEN
    ALTER TABLE "tenant_data_key" ADD CONSTRAINT "tenant_data_key_active_version_check"
      CHECK ("active_version" BETWEEN 1 AND 999999);
  END IF;
END
$mig$;
--> statement-breakpoint

CREATE TABLE IF NOT EXISTS "tenant_data_key_rotation" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "tenant_id" uuid NOT NULL REFERENCES "tenant"("id") ON DELETE CASCADE,
  "from_version" integer NOT NULL,
  "to_version" integer NOT NULL,
  "status" varchar(16) NOT NULL DEFAULT 'running',
  "resealed_count" integer NOT NULL DEFAULT 0,
  "remaining_count" integer NOT NULL DEFAULT 0,
  "unreadable_count" integer NOT NULL DEFAULT 0,
  "blocked_reason" varchar(64),
  "progress" jsonb NOT NULL DEFAULT '{}'::jsonb,
  "started_by" uuid,
  "started_at" timestamptz NOT NULL DEFAULT now(),
  "updated_at" timestamptz NOT NULL DEFAULT now(),
  "resealed_at" timestamptz,
  "completed_at" timestamptz,
  "next_run_at" timestamptz NOT NULL DEFAULT now(),
  "lease_owner" varchar(64),
  "lease_expires_at" timestamptz,
  CONSTRAINT "tenant_data_key_rotation_values_check" CHECK (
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
  )
);
--> statement-breakpoint

CREATE UNIQUE INDEX IF NOT EXISTS "tenant_data_key_rotation_running_idx"
  ON "tenant_data_key_rotation" ("tenant_id")
  WHERE "status" = 'running';
--> statement-breakpoint

CREATE INDEX IF NOT EXISTS "tenant_data_key_rotation_tenant_started_idx"
  ON "tenant_data_key_rotation" ("tenant_id", "started_at");
--> statement-breakpoint

ALTER TABLE "tenant_data_key_rotation" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "tenant_data_key_rotation" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint

DO $mig$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_policies
    WHERE tablename = 'tenant_data_key_rotation' AND policyname = 'tenant_data_key_rotation_tenant_isolation'
  ) THEN
    CREATE POLICY "tenant_data_key_rotation_tenant_isolation" ON "tenant_data_key_rotation"
      FOR ALL
      USING ("ellmgate_tenant_rls_check"("tenant_id"))
      WITH CHECK ("ellmgate_tenant_rls_check"("tenant_id"));
  END IF;
END
$mig$;

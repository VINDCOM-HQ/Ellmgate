DO $$
BEGIN
  IF to_regclass('public.enrollment_token') IS NULL THEN
    RETURN;
  END IF;
  ALTER TABLE "enrollment_token" ADD COLUMN IF NOT EXISTS "token_class" varchar(16) NOT NULL DEFAULT 'legacy';
  ALTER TABLE "enrollment_token" ADD COLUMN IF NOT EXISTS "enrollment_key_enc" text;
  ALTER TABLE "enrollment_token" ADD COLUMN IF NOT EXISTS "hourly_cap" integer;
  ALTER TABLE "enrollment_token" ADD COLUMN IF NOT EXISTS "usage_alerted_at" timestamp with time zone;
  ALTER TABLE "enrollment_token" ADD COLUMN IF NOT EXISTS "revoked_at" timestamp with time zone;
  ALTER TABLE "enrollment_token" ADD COLUMN IF NOT EXISTS "revoked_by" uuid;
END $$;
--> statement-breakpoint
DO $$
BEGIN
  IF to_regclass('public.enrollment_token') IS NULL THEN
    RETURN;
  END IF;
  UPDATE "enrollment_token"
  SET "revoked" = true, "revoked_at" = COALESCE("revoked_at", now())
  WHERE "token_class" = 'legacy' AND ("revoked" = false OR "revoked_at" IS NULL);
END $$;
--> statement-breakpoint
ALTER TABLE "enrollment_token" DROP CONSTRAINT IF EXISTS "enrollment_token_token_hash_unique";
--> statement-breakpoint
DROP INDEX IF EXISTS "enrollment_token_hash_idx";
--> statement-breakpoint
ALTER TABLE "enrollment_token" DROP COLUMN IF EXISTS "token_hash";
--> statement-breakpoint
ALTER TABLE "enrollment_token" DROP COLUMN IF EXISTS "token_enc";
--> statement-breakpoint
DO $$
BEGIN
  IF to_regclass('public.enrollment_token') IS NULL THEN
    RETURN;
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'enrollment_token_class_check' AND conrelid = 'public.enrollment_token'::regclass
  ) THEN
    ALTER TABLE "enrollment_token" ADD CONSTRAINT "enrollment_token_class_check" CHECK (
      "token_class" IN ('link', 'bulk', 'legacy')
      AND ("token_class" = 'legacy' OR "enrollment_key_enc" IS NOT NULL)
      AND (
        "token_class" <> 'link'
        OR (
          "max_activations" = 1
          AND "expires_at" IS NOT NULL
          AND "expires_at" <= "created_at" + interval '11 minutes'
        )
      )
    );
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'enrollment_token_bulk_limits_check' AND conrelid = 'public.enrollment_token'::regclass
  ) THEN
    ALTER TABLE "enrollment_token" ADD CONSTRAINT "enrollment_token_bulk_limits_check" CHECK (
      "token_class" <> 'bulk'
      OR (
        "max_activations" > 0
        AND "hourly_cap" > 0
        AND "expires_at" IS NOT NULL
        AND "expires_at" <= "created_at" + interval '90 days 1 minute'
      )
    );
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'enrollment_token_revoked_by_user_id_fk' AND conrelid = 'public.enrollment_token'::regclass
  ) THEN
    ALTER TABLE "enrollment_token"
      ADD CONSTRAINT "enrollment_token_revoked_by_user_id_fk"
      FOREIGN KEY ("revoked_by") REFERENCES "user"("id") ON DELETE SET NULL;
  END IF;
END $$;
--> statement-breakpoint
DO $$
BEGIN
  IF to_regclass('public.enrollment_activation') IS NULL THEN
    RETURN;
  END IF;
  ALTER TABLE "enrollment_activation" ADD COLUMN IF NOT EXISTS "status" varchar(16) NOT NULL DEFAULT 'active';
  ALTER TABLE "enrollment_activation" ADD COLUMN IF NOT EXISTS "device_key_pub" varchar(43);
  ALTER TABLE "enrollment_activation" ADD COLUMN IF NOT EXISTS "device_key_thumbprint" varchar(43);
  ALTER TABLE "enrollment_activation" ADD COLUMN IF NOT EXISTS "revoked_at" timestamp with time zone;
  ALTER TABLE "enrollment_activation" ADD COLUMN IF NOT EXISTS "revoked_by" uuid;
  ALTER TABLE "enrollment_activation" ADD COLUMN IF NOT EXISTS "unenrolled_at" timestamp with time zone;
  ALTER TABLE "enrollment_activation" ADD COLUMN IF NOT EXISTS "last_heartbeat_at" timestamp with time zone;
  ALTER TABLE "enrollment_activation" ALTER COLUMN "hostname" DROP NOT NULL;
  ALTER TABLE "enrollment_activation" ALTER COLUMN "platform" DROP NOT NULL;
  ALTER TABLE "enrollment_activation" ALTER COLUMN "arch" DROP NOT NULL;
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'enrollment_activation_status_check' AND conrelid = 'public.enrollment_activation'::regclass
  ) THEN
    ALTER TABLE "enrollment_activation" ADD CONSTRAINT "enrollment_activation_status_check" CHECK (
      "status" IN ('active', 'revoked', 'unenrolled')
      AND ("status" <> 'revoked' OR "revoked_at" IS NOT NULL)
      AND ("status" <> 'unenrolled' OR "unenrolled_at" IS NOT NULL)
      AND (("device_key_pub" IS NULL) = ("device_key_thumbprint" IS NULL))
    );
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'enrollment_activation_revoked_by_user_id_fk'
      AND conrelid = 'public.enrollment_activation'::regclass
  ) THEN
    ALTER TABLE "enrollment_activation"
      ADD CONSTRAINT "enrollment_activation_revoked_by_user_id_fk"
      FOREIGN KEY ("revoked_by") REFERENCES "user"("id") ON DELETE SET NULL;
  END IF;
END $$;
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "enrollment_activation_device_key_idx"
  ON "enrollment_activation" ("device_key_thumbprint")
  WHERE "device_key_thumbprint" IS NOT NULL;
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "enrollment_activation_tenant_status_idx"
  ON "enrollment_activation" ("tenant_id", "status");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "enrollment_activation_token_created_idx"
  ON "enrollment_activation" ("token_id", "created_at");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "enrollment_activation_revoked_feed_idx"
  ON "enrollment_activation" ("tenant_id", "revoked_at", "id")
  WHERE "status" = 'revoked';
--> statement-breakpoint
DO $$
BEGIN
  IF to_regclass('public.agent_registration') IS NULL OR to_regclass('public.enrollment_activation') IS NULL THEN
    RETURN;
  END IF;
  ALTER TABLE "agent_registration" ADD COLUMN IF NOT EXISTS "enrollment_activation_id" uuid;
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'agent_registration_enrollment_activation_id_fk'
      AND conrelid = 'public.agent_registration'::regclass
  ) THEN
    ALTER TABLE "agent_registration"
      ADD CONSTRAINT "agent_registration_enrollment_activation_id_fk"
      FOREIGN KEY ("enrollment_activation_id") REFERENCES "enrollment_activation"("id") ON DELETE SET NULL;
  END IF;
END $$;
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "agent_reg_enrollment_activation_idx"
  ON "agent_registration" ("enrollment_activation_id")
  WHERE "enrollment_activation_id" IS NOT NULL;

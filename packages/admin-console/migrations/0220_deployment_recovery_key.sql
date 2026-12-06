CREATE TABLE IF NOT EXISTS "deployment_recovery_key" (
  "tenant_id" uuid PRIMARY KEY NOT NULL REFERENCES "tenant"("id") ON DELETE CASCADE,
  "kid" varchar(32) NOT NULL,
  "public_key" text NOT NULL,
  "source" varchar(16) NOT NULL,
  "rotated_from_kid" varchar(32),
  "rotation_sig" text,
  "restore_endorsement_sig" text,
  "created_by" uuid,
  "created_at" timestamptz NOT NULL DEFAULT now(),
  "updated_at" timestamptz NOT NULL DEFAULT now()
);
--> statement-breakpoint
DO $mig$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'deployment_recovery_key_source_check') THEN
    ALTER TABLE "deployment_recovery_key" ADD CONSTRAINT "deployment_recovery_key_source_check"
      CHECK ("source" IN ('setup', 'generated', 'rotated', 'restored'));
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'deployment_recovery_key_rotation_check') THEN
    ALTER TABLE "deployment_recovery_key" ADD CONSTRAINT "deployment_recovery_key_rotation_check"
      CHECK (("rotated_from_kid" IS NULL) = ("rotation_sig" IS NULL));
  END IF;
END
$mig$;
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "deployment_recovery_key_kid_idx" ON "deployment_recovery_key" ("kid");
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "dr_restore_pending" (
  "deployment_id" uuid PRIMARY KEY NOT NULL,
  "singleton" boolean NOT NULL DEFAULT true,
  "recovery_kid" varchar(32) NOT NULL,
  "recovery_public_key" text NOT NULL,
  "signing_kid" varchar(32) NOT NULL,
  "signing_public_key" text NOT NULL,
  "signing_private_key_enc" text NOT NULL,
  "wrapped_dek" text NOT NULL,
  "dek_provider" text NOT NULL,
  "created_at" timestamptz NOT NULL DEFAULT now()
);
--> statement-breakpoint
DO $mig$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'dr_restore_pending_singleton_check') THEN
    ALTER TABLE "dr_restore_pending" ADD CONSTRAINT "dr_restore_pending_singleton_check" CHECK ("singleton");
  END IF;
END
$mig$;
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "dr_restore_pending_singleton_idx" ON "dr_restore_pending" ("singleton");

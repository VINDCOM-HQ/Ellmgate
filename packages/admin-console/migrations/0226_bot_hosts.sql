ALTER TABLE "tenant" ADD COLUMN IF NOT EXISTS "bot_host_platforms" jsonb NOT NULL
  DEFAULT '{"teams":true,"slack":true,"discord":false}'::jsonb;
--> statement-breakpoint
ALTER TABLE "user" ADD COLUMN IF NOT EXISTS "last_interactive_sign_in_at" timestamp with time zone;
--> statement-breakpoint
ALTER TABLE "user" ADD COLUMN IF NOT EXISTS "idp_groups_snapshot" jsonb;
--> statement-breakpoint
ALTER TABLE "user" ADD COLUMN IF NOT EXISTS "idp_groups_snapshot_at" timestamp with time zone;
--> statement-breakpoint
ALTER TABLE "user" ADD COLUMN IF NOT EXISTS "is_guest" boolean NOT NULL DEFAULT false;
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "user_id_tenant_idx" ON "user" ("id", "tenant_id");
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "bot_revocation_event" (
  "id" uuid PRIMARY KEY NOT NULL DEFAULT gen_random_uuid(),
  "tenant_id" uuid NOT NULL REFERENCES "tenant"("id") ON DELETE CASCADE,
  "kind" varchar(16) NOT NULL,
  "bot_host_id" uuid,
  "replica_id" uuid,
  "key_thumbprint" varchar(43),
  "user_id" uuid,
  "epoch" bigint,
  "occurred_at" timestamp with time zone NOT NULL DEFAULT now()
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "bot_revocation_event_feed_idx" ON "bot_revocation_event" ("tenant_id", "occurred_at", "id");
--> statement-breakpoint
ALTER TABLE "enrollment_token" ADD COLUMN IF NOT EXISTS "bot_host_id" uuid;
--> statement-breakpoint
DO $mig$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'bot_revocation_event_kind_check') THEN
    ALTER TABLE "bot_revocation_event" ADD CONSTRAINT "bot_revocation_event_kind_check" CHECK (
      ("kind" = 'bot-host' AND "bot_host_id" IS NOT NULL)
      OR ("kind" = 'bot-replica' AND "bot_host_id" IS NOT NULL AND "replica_id" IS NOT NULL AND "key_thumbprint" IS NOT NULL)
      OR ("kind" = 'bot-epoch' AND "bot_host_id" IS NOT NULL AND "epoch" > 0)
      OR ("kind" = 'user-offboarded' AND "user_id" IS NOT NULL)
    );
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'tenant_bot_host_platforms_check') THEN
    ALTER TABLE "tenant" ADD CONSTRAINT "tenant_bot_host_platforms_check" CHECK (
      jsonb_typeof("bot_host_platforms") = 'object'
    );
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'enrollment_token_bot_replica_check') THEN
    ALTER TABLE "enrollment_token" ADD CONSTRAINT "enrollment_token_bot_replica_check" CHECK (
      ("token_class" = 'bot_replica') = ("bot_host_id" IS NOT NULL)
      AND (
        "token_class" <> 'bot_replica'
        OR (
          "max_activations" = 1
          AND "expires_at" IS NOT NULL
          AND "expires_at" <= "created_at" + interval '1 day 1 minute'
        )
      )
    );
  END IF;
END
$mig$;
--> statement-breakpoint
DO $mig$
DECLARE
  wanted text;
BEGIN
  CREATE TEMP TABLE "enrollment_token_class_probe" (LIKE "enrollment_token") ON COMMIT DROP;
  ALTER TABLE "enrollment_token_class_probe" ADD CONSTRAINT "enrollment_token_class_probe_check" CHECK (
    "token_class" IN ('link', 'bulk', 'legacy', 'bot_replica')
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
  SELECT pg_get_constraintdef(oid) INTO wanted FROM pg_constraint
  WHERE conname = 'enrollment_token_class_probe_check' AND conrelid = 'enrollment_token_class_probe'::regclass;
  DROP TABLE "enrollment_token_class_probe";
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'enrollment_token_class_check'
      AND conrelid = 'public.enrollment_token'::regclass
      AND pg_get_constraintdef(oid) = wanted
  ) THEN
    ALTER TABLE "enrollment_token" DROP CONSTRAINT IF EXISTS "enrollment_token_class_check";
    ALTER TABLE "enrollment_token" ADD CONSTRAINT "enrollment_token_class_check" CHECK (
      "token_class" IN ('link', 'bulk', 'legacy', 'bot_replica')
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
END
$mig$;
--> statement-breakpoint
DO $mig$
DECLARE
  wanted text;
BEGIN
  CREATE TEMP TABLE "enrollment_activation_scope_probe" (LIKE "enrollment_activation") ON COMMIT DROP;
  ALTER TABLE "enrollment_activation_scope_probe" ADD CONSTRAINT "enrollment_activation_scope_probe_check"
    CHECK ("scope" IS NULL OR "scope" IN ('machine', 'user', 'bot_replica'));
  SELECT pg_get_constraintdef(oid) INTO wanted FROM pg_constraint
  WHERE conname = 'enrollment_activation_scope_probe_check'
    AND conrelid = 'enrollment_activation_scope_probe'::regclass;
  DROP TABLE "enrollment_activation_scope_probe";
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'enrollment_activation_scope_check'
      AND conrelid = 'public.enrollment_activation'::regclass
      AND pg_get_constraintdef(oid) = wanted
  ) THEN
    ALTER TABLE "enrollment_activation" DROP CONSTRAINT IF EXISTS "enrollment_activation_scope_check";
    ALTER TABLE "enrollment_activation" ADD CONSTRAINT "enrollment_activation_scope_check"
      CHECK ("scope" IS NULL OR "scope" IN ('machine', 'user', 'bot_replica'));
  END IF;
END
$mig$;
--> statement-breakpoint
DO $mig$
BEGIN
  ALTER TABLE "bot_revocation_event" ENABLE ROW LEVEL SECURITY;
  ALTER TABLE "bot_revocation_event" FORCE ROW LEVEL SECURITY;
  DROP POLICY IF EXISTS "bot_revocation_event_access" ON "bot_revocation_event";
  CREATE POLICY "bot_revocation_event_access" ON "bot_revocation_event" FOR ALL
    USING (enrollment_deployment_check(tenant_id)) WITH CHECK (enrollment_deployment_check(tenant_id));
  DROP POLICY IF EXISTS "bot_revocation_event_deployment_guard" ON "bot_revocation_event";
  CREATE POLICY "bot_revocation_event_deployment_guard" ON "bot_revocation_event" AS RESTRICTIVE FOR ALL
    USING (enrollment_deployment_check(tenant_id)) WITH CHECK (enrollment_deployment_check(tenant_id));
END
$mig$;

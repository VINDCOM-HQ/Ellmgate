DO $mig$
DECLARE
  tbl text;
  occupied boolean;
BEGIN
  IF to_regclass('public.bot_host') IS NULL THEN
    RETURN;
  END IF;
  IF EXISTS (SELECT 1 FROM "__migrations" WHERE "name" = 'ee-0004_bot_hosts') THEN
    RAISE EXCEPTION 'Bot host tables are installed: roll back the Enterprise migration ee-0004_bot_hosts before 0226_bot_hosts';
  END IF;
  FOREACH tbl IN ARRAY ARRAY['bot_discord_link', 'bot_identity_mapping', 'bot_host_lease', 'bot_host_replica', 'bot_host'] LOOP
    IF to_regclass(format('public.%I', tbl)) IS NOT NULL THEN
      EXECUTE format('ALTER TABLE %I NO FORCE ROW LEVEL SECURITY', tbl);
      EXECUTE format('SELECT EXISTS (SELECT 1 FROM %I)', tbl) INTO occupied;
      IF occupied THEN
        RAISE EXCEPTION 'Bot host table % still holds rows: delete the bot host data, or restore the Enterprise edition and roll back ee-0004_bot_hosts, before 0226_bot_hosts', tbl;
      END IF;
    END IF;
  END LOOP;
  ALTER TABLE "enrollment_token" DROP CONSTRAINT IF EXISTS "enrollment_token_bot_host_fk";
  DROP INDEX IF EXISTS "enrollment_token_bot_host_idx";
  DROP TABLE IF EXISTS "bot_discord_link", "bot_identity_mapping", "bot_host_lease", "bot_host_replica", "bot_host";
END
$mig$;
--> statement-breakpoint
DELETE FROM "enrollment_activation"
WHERE "scope" = 'bot_replica';
--> statement-breakpoint
DELETE FROM "enrollment_token"
WHERE "token_class" = 'bot_replica';
--> statement-breakpoint
ALTER TABLE "enrollment_token" DROP CONSTRAINT IF EXISTS "enrollment_token_bot_replica_check";
--> statement-breakpoint
ALTER TABLE "enrollment_token" DROP COLUMN IF EXISTS "bot_host_id";
--> statement-breakpoint
ALTER TABLE "enrollment_token" DROP CONSTRAINT IF EXISTS "enrollment_token_class_check";
--> statement-breakpoint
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
--> statement-breakpoint
ALTER TABLE "enrollment_activation" DROP CONSTRAINT IF EXISTS "enrollment_activation_scope_check";
--> statement-breakpoint
ALTER TABLE "enrollment_activation" ADD CONSTRAINT "enrollment_activation_scope_check"
  CHECK ("scope" IS NULL OR "scope" IN ('machine', 'user'));
--> statement-breakpoint
DROP TABLE IF EXISTS "bot_revocation_event";
--> statement-breakpoint
DO $mig$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE contype = 'f' AND conindid = to_regclass('user_id_tenant_idx')
  ) THEN
    DROP INDEX IF EXISTS "user_id_tenant_idx";
  END IF;
END
$mig$;
--> statement-breakpoint
ALTER TABLE "tenant" DROP CONSTRAINT IF EXISTS "tenant_bot_host_platforms_check";
--> statement-breakpoint
ALTER TABLE "tenant" DROP COLUMN IF EXISTS "bot_host_platforms";
--> statement-breakpoint
ALTER TABLE "user"
  DROP COLUMN IF EXISTS "last_interactive_sign_in_at",
  DROP COLUMN IF EXISTS "idp_groups_snapshot",
  DROP COLUMN IF EXISTS "idp_groups_snapshot_at",
  DROP COLUMN IF EXISTS "is_guest";
--> statement-breakpoint
DELETE FROM "__migrations" WHERE "name" = '0226_bot_hosts';

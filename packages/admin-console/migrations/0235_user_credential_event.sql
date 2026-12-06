ALTER TABLE "user" ADD COLUMN IF NOT EXISTS "credential_version" integer NOT NULL DEFAULT 0;
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "user_credential_event" (
  "id" uuid PRIMARY KEY NOT NULL DEFAULT gen_random_uuid(),
  "tenant_id" uuid NOT NULL REFERENCES "tenant"("id") ON DELETE CASCADE,
  "user_id" uuid NOT NULL REFERENCES "user"("id") ON DELETE CASCADE,
  "credential_version" integer NOT NULL,
  "tokens_valid_after" timestamp with time zone,
  "occurred_at" timestamp with time zone NOT NULL DEFAULT now()
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "user_credential_event_feed_idx" ON "user_credential_event" ("tenant_id", "occurred_at", "id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "user_credential_event_user_idx" ON "user_credential_event" ("user_id");
--> statement-breakpoint
DO $mig$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'user_credential_event_version_check') THEN
    ALTER TABLE "user_credential_event" ADD CONSTRAINT "user_credential_event_version_check" CHECK ("credential_version" > 0);
  END IF;
END
$mig$;
--> statement-breakpoint
ALTER TABLE "user_credential_event" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "user_credential_event" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
DROP POLICY IF EXISTS "user_credential_event_access" ON "user_credential_event";
--> statement-breakpoint
CREATE POLICY "user_credential_event_access" ON "user_credential_event" FOR ALL
  USING (enrollment_deployment_check(tenant_id)) WITH CHECK (enrollment_deployment_check(tenant_id));
--> statement-breakpoint
DROP POLICY IF EXISTS "user_credential_event_deployment_guard" ON "user_credential_event";
--> statement-breakpoint
CREATE POLICY "user_credential_event_deployment_guard" ON "user_credential_event" AS RESTRICTIVE FOR ALL
  USING (enrollment_deployment_check(tenant_id)) WITH CHECK (enrollment_deployment_check(tenant_id));
--> statement-breakpoint
CREATE OR REPLACE FUNCTION "ellmgate_record_user_credential_event"()
RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog, public AS $fn$
BEGIN
  IF enrollment_deployment_check(NEW.tenant_id) THEN
    INSERT INTO public.user_credential_event ("tenant_id", "user_id", "credential_version", "tokens_valid_after", "occurred_at")
    VALUES (NEW.tenant_id, NEW.id, NEW.credential_version, NEW.tokens_valid_after, date_trunc('milliseconds', now()));
  END IF;
  RETURN NEW;
END;
$fn$;
--> statement-breakpoint
DO $mig$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_trigger t
    JOIN pg_class c ON c.oid = t.tgrelid
    JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = 'public' AND c.relname = 'user' AND t.tgname = 'user_record_credential_event' AND NOT t.tgisinternal
  ) THEN
    CREATE TRIGGER "user_record_credential_event"
      AFTER UPDATE OF "credential_version" ON "user"
      FOR EACH ROW
      WHEN (NEW.credential_version > OLD.credential_version AND NEW.credential_version > 0)
      EXECUTE FUNCTION "ellmgate_record_user_credential_event"();
  END IF;
END
$mig$;

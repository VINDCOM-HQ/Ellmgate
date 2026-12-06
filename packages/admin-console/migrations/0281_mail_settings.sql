CREATE TABLE IF NOT EXISTS "mail_settings" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "tenant_id" uuid NOT NULL REFERENCES "tenant"("id") ON DELETE CASCADE,
  "enabled" boolean NOT NULL DEFAULT false,
  "host" varchar(253),
  "port" integer NOT NULL DEFAULT 587,
  "security" varchar(16) NOT NULL DEFAULT 'starttls',
  "username" varchar(256),
  "password_enc" text,
  "from_address" varchar(254),
  "reply_to" varchar(254),
  "updated_by" uuid,
  "created_at" timestamptz NOT NULL DEFAULT now(),
  "updated_at" timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT "mail_settings_tenant_uniq" UNIQUE ("tenant_id")
);
--> statement-breakpoint

DO $mig$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'mail_settings_values_check') THEN
    ALTER TABLE "mail_settings" ADD CONSTRAINT "mail_settings_values_check"
      CHECK (
        "security" IN ('starttls', 'tls')
        AND "port" BETWEEN 1 AND 65535
        AND ("enabled" = false OR ("host" IS NOT NULL AND "from_address" IS NOT NULL))
        AND ("password_enc" IS NULL OR ("username" IS NOT NULL AND char_length("password_enc") BETWEEN 1 AND 8192))
        AND ("host" IS NULL OR "host" !~ '[[:space:][:cntrl:]]')
        AND ("username" IS NULL OR "username" !~ '[[:cntrl:]]')
        AND ("from_address" IS NULL OR "from_address" !~ '[[:space:][:cntrl:]]')
        AND ("reply_to" IS NULL OR "reply_to" !~ '[[:space:][:cntrl:]]')
      );
  END IF;
END
$mig$;
--> statement-breakpoint

ALTER TABLE "mail_settings" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "mail_settings" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint

DO $mig$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_policies
    WHERE tablename = 'mail_settings' AND policyname = 'mail_settings_tenant_isolation'
  ) THEN
    CREATE POLICY "mail_settings_tenant_isolation" ON "mail_settings"
      FOR ALL
      USING ("ellmgate_tenant_rls_check"("tenant_id"))
      WITH CHECK ("ellmgate_tenant_rls_check"("tenant_id"));
  END IF;
END
$mig$;

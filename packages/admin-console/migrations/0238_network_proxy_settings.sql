CREATE TABLE IF NOT EXISTS "network_proxy_settings" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "tenant_id" uuid NOT NULL REFERENCES "tenant"("id") ON DELETE CASCADE,
  "enabled" boolean NOT NULL DEFAULT false,
  "url" varchar(2048),
  "bypass" jsonb NOT NULL DEFAULT '[]'::jsonb,
  "credentials_enc" text,
  "updated_by" uuid,
  "created_at" timestamptz NOT NULL DEFAULT now(),
  "updated_at" timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT "network_proxy_settings_tenant_uniq" UNIQUE ("tenant_id")
);
--> statement-breakpoint

DO $mig$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'network_proxy_settings_values_check') THEN
    ALTER TABLE "network_proxy_settings" ADD CONSTRAINT "network_proxy_settings_values_check"
      CHECK (
        ("enabled" = false OR "url" IS NOT NULL)
        AND ("url" IS NULL OR "url" ~ '^https?://')
        AND jsonb_typeof("bypass") = 'array'
        AND jsonb_array_length("bypass") <= 100
        AND ("credentials_enc" IS NULL OR char_length("credentials_enc") BETWEEN 1 AND 8192)
      );
  END IF;
END
$mig$;
--> statement-breakpoint

ALTER TABLE "network_proxy_settings" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "network_proxy_settings" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint

DO $mig$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_policies
    WHERE tablename = 'network_proxy_settings' AND policyname = 'network_proxy_settings_tenant_isolation'
  ) THEN
    CREATE POLICY "network_proxy_settings_tenant_isolation" ON "network_proxy_settings"
      FOR ALL
      USING ("ellmgate_tenant_rls_check"("tenant_id"))
      WITH CHECK ("ellmgate_tenant_rls_check"("tenant_id"));
  END IF;
END
$mig$;

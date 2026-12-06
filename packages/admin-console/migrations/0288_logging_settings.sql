CREATE TABLE IF NOT EXISTS "logging_settings" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "tenant_id" uuid NOT NULL REFERENCES "tenant"("id") ON DELETE CASCADE,
  "level" varchar(8) NOT NULL,
  "components" jsonb NOT NULL DEFAULT '{}'::jsonb,
  "updated_by" uuid,
  "created_at" timestamptz NOT NULL DEFAULT now(),
  "updated_at" timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT "logging_settings_tenant_uniq" UNIQUE ("tenant_id")
);
--> statement-breakpoint

DO $mig$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'logging_settings_values_check') THEN
    ALTER TABLE "logging_settings" ADD CONSTRAINT "logging_settings_values_check"
      CHECK (
        "level" IN ('error', 'warn', 'info', 'debug')
        AND jsonb_typeof("components") = 'object'
        AND "components" - ARRAY['engine', 'tui', 'desktop', 'vscode', 'netproxy', 'gateway', 'webui'] = '{}'::jsonb
        AND NOT jsonb_path_exists(
          "components",
          '$.* ? (@.type() != "string" || !(@ == "error" || @ == "warn" || @ == "info" || @ == "debug"))'
        )
      );
  END IF;
END
$mig$;
--> statement-breakpoint

ALTER TABLE "logging_settings" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "logging_settings" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint

DO $mig$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_policies
    WHERE tablename = 'logging_settings' AND policyname = 'logging_settings_tenant_isolation'
  ) THEN
    CREATE POLICY "logging_settings_tenant_isolation" ON "logging_settings"
      FOR ALL
      USING ("ellmgate_tenant_rls_check"("tenant_id"))
      WITH CHECK ("ellmgate_tenant_rls_check"("tenant_id"));
  END IF;
END
$mig$;

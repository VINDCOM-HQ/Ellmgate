CREATE TABLE IF NOT EXISTS "document_settings" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "tenant_id" uuid NOT NULL REFERENCES "tenant"("id") ON DELETE CASCADE,
  "page_previews_to_model" boolean NOT NULL DEFAULT true,
  "updated_by" uuid,
  "created_at" timestamptz NOT NULL DEFAULT now(),
  "updated_at" timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT "document_settings_tenant_uniq" UNIQUE ("tenant_id")
);
--> statement-breakpoint

ALTER TABLE "document_settings" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "document_settings" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint

DO $mig$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_policies
    WHERE tablename = 'document_settings' AND policyname = 'document_settings_tenant_isolation'
  ) THEN
    CREATE POLICY "document_settings_tenant_isolation" ON "document_settings"
      FOR ALL
      USING ("ellmgate_tenant_rls_check"("tenant_id"))
      WITH CHECK ("ellmgate_tenant_rls_check"("tenant_id"));
  END IF;
END
$mig$;

CREATE TABLE IF NOT EXISTS "console_assistant_doc_source" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "tenant_id" uuid NOT NULL REFERENCES "tenant"("id") ON DELETE CASCADE,
  "name" varchar(80) NOT NULL,
  "url" varchar(2048) NOT NULL,
  "created_at" timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT "console_assistant_doc_source_tenant_url_uniq" UNIQUE ("tenant_id", "url")
);
--> statement-breakpoint

ALTER TABLE "console_assistant_doc_source" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "console_assistant_doc_source" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint

DO $mig$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_policies
    WHERE tablename = 'console_assistant_doc_source' AND policyname = 'console_assistant_doc_source_tenant_isolation'
  ) THEN
    CREATE POLICY "console_assistant_doc_source_tenant_isolation" ON "console_assistant_doc_source"
      FOR ALL
      USING ("ellmgate_tenant_rls_check"("tenant_id"))
      WITH CHECK ("ellmgate_tenant_rls_check"("tenant_id"));
  END IF;
END
$mig$;

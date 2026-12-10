CREATE TABLE IF NOT EXISTS "audit_fingerprint_key" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "tenant_id" uuid NOT NULL REFERENCES "tenant"("id") ON DELETE CASCADE,
  "version" integer NOT NULL,
  "key_enc" text NOT NULL,
  "created_by" uuid,
  "created_at" timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT "audit_fingerprint_key_tenant_version_uniq" UNIQUE ("tenant_id", "version"),
  CONSTRAINT "audit_fingerprint_key_version_range" CHECK ("version" BETWEEN 1 AND 1000000)
);
--> statement-breakpoint

ALTER TABLE "audit_fingerprint_key" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "audit_fingerprint_key" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint

DO $mig$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_policies
    WHERE tablename = 'audit_fingerprint_key' AND policyname = 'audit_fingerprint_key_tenant_isolation'
  ) THEN
    CREATE POLICY "audit_fingerprint_key_tenant_isolation" ON "audit_fingerprint_key"
      FOR ALL
      USING ("ellmgate_tenant_rls_check"("tenant_id"))
      WITH CHECK ("ellmgate_tenant_rls_check"("tenant_id"));
  END IF;
END
$mig$;

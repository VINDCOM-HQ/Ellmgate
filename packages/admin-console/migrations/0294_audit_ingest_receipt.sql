CREATE TABLE IF NOT EXISTS "audit_ingest_receipt" (
  "tenant_id" uuid NOT NULL REFERENCES "tenant"("id") ON DELETE CASCADE,
  "route" varchar(128) NOT NULL,
  "idempotency_key" varchar(128) NOT NULL,
  "fingerprint" varchar(64) NOT NULL,
  "reply" jsonb,
  "created_at" timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT "audit_ingest_receipt_pkey" PRIMARY KEY ("tenant_id", "route", "idempotency_key"),
  CONSTRAINT "audit_ingest_receipt_route_shape" CHECK ("route" ~ '^[A-Za-z0-9_.:-]{1,128}$'),
  CONSTRAINT "audit_ingest_receipt_key_shape" CHECK ("idempotency_key" ~ '^[A-Za-z0-9_-]{16,128}$')
);
--> statement-breakpoint

CREATE INDEX IF NOT EXISTS "audit_ingest_receipt_created_idx" ON "audit_ingest_receipt" ("tenant_id", "created_at");
--> statement-breakpoint

ALTER TABLE "audit_ingest_receipt" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "audit_ingest_receipt" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint

DO $mig$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_policies
    WHERE tablename = 'audit_ingest_receipt' AND policyname = 'audit_ingest_receipt_tenant_isolation'
  ) THEN
    CREATE POLICY "audit_ingest_receipt_tenant_isolation" ON "audit_ingest_receipt"
      FOR ALL
      USING ("ellmgate_tenant_rls_check"("tenant_id"))
      WITH CHECK ("ellmgate_tenant_rls_check"("tenant_id"));
  END IF;
END
$mig$;

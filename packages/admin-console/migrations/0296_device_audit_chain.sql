CREATE TABLE IF NOT EXISTS "device_audit_chain" (
  "tenant_id" uuid NOT NULL REFERENCES "tenant"("id") ON DELETE CASCADE,
  "device_id" varchar(128) NOT NULL,
  "caller" varchar(64) NOT NULL,
  "enrollment" varchar(96) NOT NULL,
  "actor_id" uuid,
  "agent_type" varchar(16) NOT NULL,
  "delivery" varchar(16) NOT NULL,
  "public_key" varchar(43),
  "last_sequence" bigint,
  "last_hash" varchar(64),
  "last_record_at" timestamptz,
  "last_report_at" timestamptz,
  "reported_records" bigint NOT NULL DEFAULT 0,
  "integrity_alerts" bigint NOT NULL DEFAULT 0,
  "findings" bigint NOT NULL DEFAULT 0,
  "last_finding" varchar(32),
  "last_finding_at" timestamptz,
  "created_at" timestamptz NOT NULL DEFAULT now(),
  "updated_at" timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT "device_audit_chain_pkey" PRIMARY KEY ("tenant_id", "device_id", "caller", "enrollment"),
  CONSTRAINT "device_audit_chain_agent_type" CHECK ("agent_type" IN ('tui', 'desktop', 'vscode')),
  CONSTRAINT "device_audit_chain_delivery" CHECK ("delivery" IN ('records', 'reports')),
  CONSTRAINT "device_audit_chain_public_key_shape" CHECK ("public_key" IS NULL OR "public_key" ~ '^[A-Za-z0-9_-]{43}$'),
  CONSTRAINT "device_audit_chain_last_hash_shape" CHECK ("last_hash" IS NULL OR "last_hash" ~ '^[0-9a-f]{64}$'),
  CONSTRAINT "device_audit_chain_last_sequence_range" CHECK ("last_sequence" IS NULL OR "last_sequence" >= 0),
  CONSTRAINT "device_audit_chain_counters" CHECK ("reported_records" >= 0 AND "integrity_alerts" >= 0 AND "findings" >= 0)
);
--> statement-breakpoint

CREATE INDEX IF NOT EXISTS "device_audit_chain_report_idx" ON "device_audit_chain" ("tenant_id", "last_report_at");
--> statement-breakpoint

ALTER TABLE "device_audit_chain" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "device_audit_chain" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint

DO $mig$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_policies
    WHERE tablename = 'device_audit_chain' AND policyname = 'device_audit_chain_tenant_isolation'
  ) THEN
    CREATE POLICY "device_audit_chain_tenant_isolation" ON "device_audit_chain"
      FOR ALL
      USING ("ellmgate_tenant_rls_check"("tenant_id"))
      WITH CHECK ("ellmgate_tenant_rls_check"("tenant_id"));
  END IF;
END
$mig$;

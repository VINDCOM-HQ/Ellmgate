ALTER TABLE "security_config" ADD COLUMN IF NOT EXISTS "allow_open_telemetry_export" boolean NOT NULL DEFAULT false;

CREATE TABLE IF NOT EXISTS "appsec_finding" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "tenant_id" uuid NOT NULL REFERENCES "tenant"("id") ON DELETE CASCADE,
  "fingerprint" varchar(64) NOT NULL,
  "repo_full_name" varchar(255) NOT NULL,
  "commit_sha" varchar(40) NOT NULL,
  "pr_number" integer,
  "branch" varchar(255),
  "rule" jsonb NOT NULL,
  "location" jsonb NOT NULL,
  "dataflow" jsonb NOT NULL DEFAULT '[]'::jsonb,
  "severity" varchar(16) NOT NULL,
  "status" varchar(32) NOT NULL DEFAULT 'new',
  "exploit_metadata" jsonb,
  "priority" jsonb,
  "ingest_signals" jsonb NOT NULL DEFAULT '[]'::jsonb,
  "raw_sarif" jsonb,
  "source_attestation" jsonb,
  "first_seen_at" timestamp with time zone NOT NULL DEFAULT now(),
  "last_seen_at" timestamp with time zone NOT NULL DEFAULT now(),
  "created_at" timestamp with time zone NOT NULL DEFAULT now(),
  "updated_at" timestamp with time zone NOT NULL DEFAULT now(),
  CONSTRAINT "appsec_finding_tenant_fingerprint_unique" UNIQUE("tenant_id", "fingerprint")
);

CREATE INDEX IF NOT EXISTS "appsec_finding_tenant_status_idx" ON "appsec_finding" ("tenant_id", "status");
CREATE INDEX IF NOT EXISTS "appsec_finding_tenant_repo_idx" ON "appsec_finding" ("tenant_id", "repo_full_name");

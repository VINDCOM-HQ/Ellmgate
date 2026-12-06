DO $mig$
BEGIN
  IF to_regclass('public.security_config') IS NOT NULL THEN
    ALTER TABLE "security_config" ADD COLUMN IF NOT EXISTS "store_trace_spans" boolean NOT NULL DEFAULT true;
  END IF;
END
$mig$;
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "observability_retention" (
  "tenant_id" uuid PRIMARY KEY NOT NULL REFERENCES "tenant"("id") ON DELETE CASCADE,
  "application_log_days" integer NOT NULL DEFAULT 30,
  "trace_span_days" integer NOT NULL DEFAULT 30,
  "audit_trail_days" integer NOT NULL DEFAULT 365,
  "updated_by" uuid,
  "created_at" timestamptz NOT NULL DEFAULT now(),
  "updated_at" timestamptz NOT NULL DEFAULT now()
);
--> statement-breakpoint
DO $mig$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'observability_retention_days_check') THEN
    ALTER TABLE "observability_retention" ADD CONSTRAINT "observability_retention_days_check"
      CHECK (
        "application_log_days" BETWEEN 1 AND 3650
        AND "trace_span_days" BETWEEN 1 AND 3650
        AND "audit_trail_days" BETWEEN 365 AND 3650
      );
  END IF;
END
$mig$;
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "audit_auth_failure_window" (
  "tenant_id" uuid NOT NULL REFERENCES "tenant"("id") ON DELETE CASCADE,
  "ip_address" varchar(45) NOT NULL,
  "path" varchar(512) NOT NULL,
  "window_start" timestamptz NOT NULL,
  "attempts" integer NOT NULL DEFAULT 0,
  "suppressed" integer NOT NULL DEFAULT 0,
  "first_seen" timestamptz NOT NULL DEFAULT now(),
  "last_seen" timestamptz NOT NULL DEFAULT now(),
  "summarised_at" timestamptz,
  PRIMARY KEY ("tenant_id", "ip_address", "path", "window_start")
);
--> statement-breakpoint
DO $mig$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'audit_auth_failure_window_counts_check') THEN
    ALTER TABLE "audit_auth_failure_window" ADD CONSTRAINT "audit_auth_failure_window_counts_check"
      CHECK ("attempts" >= 0 AND "suppressed" >= 0 AND "suppressed" <= "attempts");
  END IF;
END
$mig$;
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "audit_auth_failure_window_pending_idx"
  ON "audit_auth_failure_window" ("window_start")
  WHERE "summarised_at" IS NULL;
--> statement-breakpoint
DO $mig$
BEGIN
  IF to_regclass('public.trace_span') IS NOT NULL THEN
    CREATE INDEX IF NOT EXISTS "trace_span_tenant_request_idx"
      ON "trace_span" ("tenant_id", (("attributes" ->> 'request_id')));
  END IF;
END
$mig$;

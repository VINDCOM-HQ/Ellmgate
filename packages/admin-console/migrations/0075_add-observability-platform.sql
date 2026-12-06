CREATE TABLE IF NOT EXISTS "application_log" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "tenant_id" uuid REFERENCES "tenant"("id") ON DELETE CASCADE,
  "service_name" varchar(128) NOT NULL,
  "level" varchar(16) NOT NULL,
  "message" varchar(8192) NOT NULL,
  "request_id" varchar(128),
  "trace_id" varchar(64),
  "session_id" varchar(255),
  "user_id" uuid REFERENCES "user"("id") ON DELETE SET NULL,
  "attributes" jsonb NOT NULL DEFAULT '{}'::jsonb,
  "timestamp" timestamp with time zone NOT NULL,
  "created_at" timestamp with time zone NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS "application_log_tenant_timestamp_idx" ON "application_log" ("tenant_id", "timestamp");
CREATE INDEX IF NOT EXISTS "application_log_service_timestamp_idx" ON "application_log" ("service_name", "timestamp");
CREATE INDEX IF NOT EXISTS "application_log_trace_idx" ON "application_log" ("tenant_id", "trace_id");
CREATE INDEX IF NOT EXISTS "application_log_request_idx" ON "application_log" ("tenant_id", "request_id");

CREATE TABLE IF NOT EXISTS "metric_sample" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "tenant_id" uuid REFERENCES "tenant"("id") ON DELETE CASCADE,
  "service_name" varchar(128) NOT NULL,
  "metric_name" varchar(128) NOT NULL,
  "labels" jsonb NOT NULL DEFAULT '{}'::jsonb,
  "value" double precision NOT NULL,
  "timestamp" timestamp with time zone NOT NULL,
  "created_at" timestamp with time zone NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS "metric_sample_tenant_metric_ts_idx" ON "metric_sample" ("tenant_id", "metric_name", "timestamp");
CREATE INDEX IF NOT EXISTS "metric_sample_service_metric_ts_idx" ON "metric_sample" ("service_name", "metric_name", "timestamp");

CREATE TABLE IF NOT EXISTS "metric_daily" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "tenant_id" uuid REFERENCES "tenant"("id") ON DELETE CASCADE,
  "service_name" varchar(128) NOT NULL,
  "metric_name" varchar(128) NOT NULL,
  "labels" jsonb NOT NULL DEFAULT '{}'::jsonb,
  "value" double precision NOT NULL,
  "date" date NOT NULL,
  "created_at" timestamp with time zone NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS "metric_daily_tenant_metric_date_idx" ON "metric_daily" ("tenant_id", "metric_name", "date");

ALTER TABLE "security_config" ADD COLUMN IF NOT EXISTS "allow_operational_log_export" boolean NOT NULL DEFAULT false;

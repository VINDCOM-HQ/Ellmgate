CREATE TABLE IF NOT EXISTS "trace_span" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "tenant_id" uuid NOT NULL REFERENCES "tenant"("id") ON DELETE CASCADE,
  "trace_id" varchar(64) NOT NULL,
  "span_id" varchar(32) NOT NULL,
  "parent_span_id" varchar(32),
  "name" varchar(255) NOT NULL,
  "kind" varchar(32),
  "service_name" varchar(128),
  "session_id" varchar(255),
  "user_id" uuid REFERENCES "user"("id") ON DELETE SET NULL,
  "start_time" timestamp with time zone NOT NULL,
  "end_time" timestamp with time zone,
  "duration_ms" integer,
  "status" varchar(16) NOT NULL DEFAULT 'unset',
  "attributes" jsonb NOT NULL DEFAULT '{}'::jsonb,
  "created_at" timestamp with time zone NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS "trace_span_tenant_trace_idx" ON "trace_span" ("tenant_id", "trace_id");
CREATE INDEX IF NOT EXISTS "trace_span_tenant_start_idx" ON "trace_span" ("tenant_id", "start_time");

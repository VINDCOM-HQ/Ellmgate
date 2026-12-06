CREATE TABLE IF NOT EXISTS "mcp_tool_call_capture" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "tenant_id" uuid NOT NULL REFERENCES "tenant"("id") ON DELETE CASCADE,
  "mcp_server_id" uuid NOT NULL,
  "occurred_at" timestamptz NOT NULL,
  "recorded_at" timestamptz NOT NULL DEFAULT now(),
  "retention_expires_at" timestamptz NOT NULL,
  "tool_name" text NOT NULL,
  "wire_name" text NOT NULL,
  "surface" text NOT NULL,
  "user_id" uuid NOT NULL,
  "integration_key_id" uuid,
  "request_id" uuid,
  "session_id" uuid,
  "outcome" text NOT NULL,
  "is_error" boolean NOT NULL DEFAULT false,
  "duration_ms" integer NOT NULL,
  "payloads_withheld" boolean NOT NULL,
  "arguments_truncated" boolean NOT NULL DEFAULT false,
  "result_truncated" boolean NOT NULL DEFAULT false,
  "payload_enc" text,
  CONSTRAINT "mcp_tool_call_capture_server_fk" FOREIGN KEY ("tenant_id", "mcp_server_id")
    REFERENCES "mcp_server"("tenant_id", "id") ON DELETE CASCADE
);
--> statement-breakpoint

DO $mig$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'mcp_tool_call_capture_values_check') THEN
    ALTER TABLE "mcp_tool_call_capture" ADD CONSTRAINT "mcp_tool_call_capture_values_check"
      CHECK (
        "surface" IN ('engine', 'agentic')
        AND "outcome" IN ('completed', 'timed_out', 'failed')
        AND "duration_ms" BETWEEN 0 AND 86400000
        AND char_length("tool_name") BETWEEN 1 AND 256
        AND char_length("wire_name") BETWEEN 1 AND 256
        AND "retention_expires_at" > "occurred_at"
        AND ("payloads_withheld" = false OR "payload_enc" IS NULL)
        AND ("payload_enc" IS NULL OR char_length("payload_enc") BETWEEN 1 AND 1048576)
      );
  END IF;
END
$mig$;
--> statement-breakpoint

CREATE INDEX IF NOT EXISTS "mcp_tool_call_capture_server_time_idx"
  ON "mcp_tool_call_capture" ("tenant_id", "mcp_server_id", "occurred_at" DESC, "id" DESC);
--> statement-breakpoint

CREATE INDEX IF NOT EXISTS "mcp_tool_call_capture_retention_idx"
  ON "mcp_tool_call_capture" ("retention_expires_at");
--> statement-breakpoint

ALTER TABLE "mcp_tool_call_capture" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "mcp_tool_call_capture" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint

DO $mig$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_policies
    WHERE tablename = 'mcp_tool_call_capture' AND policyname = 'mcp_tool_call_capture_tenant_isolation'
  ) THEN
    CREATE POLICY "mcp_tool_call_capture_tenant_isolation" ON "mcp_tool_call_capture"
      FOR ALL
      USING ("ellmgate_tenant_rls_check"("tenant_id"))
      WITH CHECK ("ellmgate_tenant_rls_check"("tenant_id"));
  END IF;
END
$mig$;

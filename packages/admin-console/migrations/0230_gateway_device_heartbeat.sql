CREATE INDEX IF NOT EXISTS "audit_tenant_action_created_idx" ON "audit_trail" ("tenant_id", "action", "created_at");
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "gateway_device_heartbeat" (
  "tenant_id" uuid NOT NULL REFERENCES "tenant"("id") ON DELETE CASCADE,
  "instance_id" varchar(128) NOT NULL,
  "bucket_start" timestamp with time zone NOT NULL,
  "gateway_version" varchar(64) NOT NULL,
  "min_reporting_version" integer NOT NULL,
  "heartbeats" integer NOT NULL DEFAULT 0,
  "evaluated_enforce" bigint NOT NULL DEFAULT 0,
  "evaluated_report" bigint NOT NULL DEFAULT 0,
  "refused" bigint NOT NULL DEFAULT 0,
  "would_refuse" bigint NOT NULL DEFAULT 0,
  "dropped_queue_full" bigint NOT NULL DEFAULT 0,
  "dropped_window_cap" bigint NOT NULL DEFAULT 0,
  "dropped_delivery_failed" bigint NOT NULL DEFAULT 0,
  "dropped_requests" bigint NOT NULL DEFAULT 0,
  "first_seen_at" timestamp with time zone NOT NULL DEFAULT now(),
  "last_seen_at" timestamp with time zone NOT NULL DEFAULT now(),
  CONSTRAINT "gateway_device_heartbeat_tenant_id_instance_id_bucket_start_pk" PRIMARY KEY ("tenant_id", "instance_id", "bucket_start")
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "gateway_device_heartbeat_seen_idx" ON "gateway_device_heartbeat" ("tenant_id", "last_seen_at");
--> statement-breakpoint
DO $mig$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'gateway_device_heartbeat_counts_check') THEN
    ALTER TABLE "gateway_device_heartbeat" ADD CONSTRAINT "gateway_device_heartbeat_counts_check" CHECK (
      "min_reporting_version" >= 1
      AND "heartbeats" >= 0
      AND "evaluated_enforce" >= 0
      AND "evaluated_report" >= 0
      AND "refused" >= 0
      AND "would_refuse" >= 0
      AND "dropped_queue_full" >= 0
      AND "dropped_window_cap" >= 0
      AND "dropped_delivery_failed" >= 0
      AND "dropped_requests" >= 0
      AND "instance_id" ~ '^[!-~]{1,128}$'
      AND "gateway_version" ~ '^[0-9A-Za-z.+-]{1,64}$'
    );
  END IF;
  ALTER TABLE "gateway_device_heartbeat" ENABLE ROW LEVEL SECURITY;
  ALTER TABLE "gateway_device_heartbeat" FORCE ROW LEVEL SECURITY;
  DROP POLICY IF EXISTS "gateway_device_heartbeat_access" ON "gateway_device_heartbeat";
  CREATE POLICY "gateway_device_heartbeat_access" ON "gateway_device_heartbeat" FOR ALL
    USING (enrollment_deployment_check(tenant_id)) WITH CHECK (enrollment_deployment_check(tenant_id));
  DROP POLICY IF EXISTS "gateway_device_heartbeat_deployment_guard" ON "gateway_device_heartbeat";
  CREATE POLICY "gateway_device_heartbeat_deployment_guard" ON "gateway_device_heartbeat" AS RESTRICTIVE FOR ALL
    USING (enrollment_deployment_check(tenant_id)) WITH CHECK (enrollment_deployment_check(tenant_id));
END
$mig$;

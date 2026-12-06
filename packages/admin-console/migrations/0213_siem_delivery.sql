CREATE TABLE IF NOT EXISTS siem_export_state (
  tenant_id uuid NOT NULL REFERENCES tenant(id) ON DELETE CASCADE,
  destination varchar(64) NOT NULL,
  last_success_at timestamptz,
  retention_lost_count bigint NOT NULL DEFAULT 0,
  include_logs boolean NOT NULL DEFAULT false,
  PRIMARY KEY (tenant_id, destination)
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS siem_export_ack (
  tenant_id uuid NOT NULL REFERENCES tenant(id) ON DELETE CASCADE,
  destination varchar(64) NOT NULL,
  audit_id uuid REFERENCES audit_trail(id) ON DELETE CASCADE,
  log_id uuid REFERENCES application_log(id) ON DELETE CASCADE,
  acknowledged_at timestamptz NOT NULL DEFAULT now(),
  CHECK ((audit_id IS NULL) <> (log_id IS NULL))
);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS siem_export_ack_audit_idx ON siem_export_ack(tenant_id, destination, audit_id) WHERE audit_id IS NOT NULL;
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS siem_export_ack_log_idx ON siem_export_ack(tenant_id, destination, log_id) WHERE log_id IS NOT NULL;
--> statement-breakpoint
DO $$
DECLARE tbl text;
BEGIN
  FOREACH tbl IN ARRAY ARRAY['siem_export_state', 'siem_export_ack'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', tbl);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', tbl);
    EXECUTE format('DROP POLICY IF EXISTS %I ON %I', tbl || '_access', tbl);
    EXECUTE format('CREATE POLICY %I ON %I FOR ALL USING (telemetry_deployment_check(tenant_id)) WITH CHECK (telemetry_deployment_check(tenant_id))', tbl || '_access', tbl);
    EXECUTE format('DROP POLICY IF EXISTS %I ON %I', tbl || '_deployment_guard', tbl);
    EXECUTE format('CREATE POLICY %I ON %I AS RESTRICTIVE FOR ALL USING (telemetry_deployment_check(tenant_id)) WITH CHECK (telemetry_deployment_check(tenant_id))', tbl || '_deployment_guard', tbl);
  END LOOP;
END $$;

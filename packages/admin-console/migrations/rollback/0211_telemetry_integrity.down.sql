DO $$
DECLARE tbl text;
BEGIN
  FOREACH tbl IN ARRAY ARRAY['token_usage_event','token_usage_daily','gateway_request_log','gateway_usage_rollup','application_log','trace_span','metric_sample','metric_daily','observability_retention'] LOOP
    IF to_regclass('public.' || tbl) IS NOT NULL THEN
      EXECUTE format('DROP POLICY IF EXISTS %I ON %I', tbl || '_deployment_isolation', tbl);
      EXECUTE format('DROP POLICY IF EXISTS %I ON %I', tbl || '_deployment_guard', tbl);
      EXECUTE format('ALTER TABLE %I NO FORCE ROW LEVEL SECURITY', tbl);
      EXECUTE format('ALTER TABLE %I DISABLE ROW LEVEL SECURITY', tbl);
    END IF;
  END LOOP;
END $$;
--> statement-breakpoint
DROP FUNCTION IF EXISTS telemetry_deployment_check(uuid);
--> statement-breakpoint
DROP INDEX IF EXISTS trace_span_identity_idx;
--> statement-breakpoint
DROP INDEX IF EXISTS metric_daily_identity_idx;
--> statement-breakpoint
DROP INDEX IF EXISTS metric_sample_event_identity_idx;
--> statement-breakpoint
ALTER TABLE metric_sample DROP COLUMN IF EXISTS event_key;
--> statement-breakpoint
ALTER TABLE metric_sample DROP COLUMN IF EXISTS rolled_up_at;
--> statement-breakpoint
DROP TABLE IF EXISTS metric_rollup_checkpoint;
--> statement-breakpoint
DELETE FROM __migrations WHERE name = '0211_telemetry_integrity';

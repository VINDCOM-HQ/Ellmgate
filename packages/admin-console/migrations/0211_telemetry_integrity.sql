CREATE OR REPLACE FUNCTION telemetry_deployment_check(p_tenant_id uuid)
RETURNS boolean LANGUAGE sql STABLE AS $$
  SELECT CASE WHEN p_tenant_id IS NULL THEN
    current_setting('app.telemetry_system', true) = 'on'
  ELSE
    EXISTS (SELECT 1 FROM public.tenant WHERE id = p_tenant_id AND is_deployment_tenant = true)
    AND (NULLIF(current_setting('app.tenant_id', true), '') IS NULL OR p_tenant_id::text = current_setting('app.tenant_id', true))
  END
$$;
--> statement-breakpoint
DELETE FROM trace_span a USING trace_span b
WHERE a.tenant_id = b.tenant_id AND a.trace_id = b.trace_id AND a.span_id = b.span_id AND a.id > b.id;
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS trace_span_identity_idx ON trace_span(tenant_id, trace_id, span_id);
--> statement-breakpoint
DELETE FROM metric_daily a USING metric_daily b
WHERE a.tenant_id IS NOT DISTINCT FROM b.tenant_id AND a.service_name = b.service_name
  AND a.metric_name = b.metric_name AND a.labels = b.labels AND a.date = b.date
  AND (a.created_at, a.id) < (b.created_at, b.id);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS metric_daily_identity_idx
  ON metric_daily(tenant_id, service_name, metric_name, labels, date) NULLS NOT DISTINCT;
--> statement-breakpoint
ALTER TABLE metric_sample ADD COLUMN IF NOT EXISTS event_key varchar(128);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS metric_sample_event_identity_idx ON metric_sample(tenant_id, metric_name, event_key);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS metric_rollup_checkpoint (
  date date PRIMARY KEY NOT NULL,
  completed_at timestamptz NOT NULL DEFAULT now()
);
--> statement-breakpoint
INSERT INTO metric_rollup_checkpoint(date, completed_at)
SELECT date, MAX(created_at) FROM metric_daily GROUP BY date
ON CONFLICT (date) DO NOTHING;
--> statement-breakpoint
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema='public' AND table_name='metric_sample' AND column_name='rolled_up_at') THEN
    ALTER TABLE metric_sample ADD COLUMN rolled_up_at timestamptz;
    UPDATE metric_sample sample SET rolled_up_at = daily.created_at
    FROM metric_daily daily
    WHERE daily.date = (sample.timestamp AT TIME ZONE 'UTC')::date
      AND sample.tenant_id IS NOT DISTINCT FROM daily.tenant_id
      AND sample.service_name = daily.service_name AND sample.metric_name = daily.metric_name
      AND sample.labels = daily.labels AND sample.created_at < daily.created_at;
  END IF;
END $$;
--> statement-breakpoint
DO $$
DECLARE tbl text;
BEGIN
  FOREACH tbl IN ARRAY ARRAY[
    'token_usage_event', 'token_usage_daily', 'gateway_request_log', 'gateway_usage_rollup',
    'application_log', 'trace_span', 'metric_sample', 'metric_daily', 'observability_retention'
  ] LOOP
    IF to_regclass('public.' || tbl) IS NOT NULL THEN
      EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', tbl);
      EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', tbl);
      EXECUTE format('DROP POLICY IF EXISTS %I ON %I', tbl || '_deployment_isolation', tbl);
      EXECUTE format('CREATE POLICY %I ON %I FOR ALL USING (telemetry_deployment_check(tenant_id)) WITH CHECK (telemetry_deployment_check(tenant_id))', tbl || '_deployment_isolation', tbl);
      EXECUTE format('DROP POLICY IF EXISTS %I ON %I', tbl || '_deployment_guard', tbl);
      EXECUTE format('CREATE POLICY %I ON %I AS RESTRICTIVE FOR ALL USING (telemetry_deployment_check(tenant_id)) WITH CHECK (telemetry_deployment_check(tenant_id))', tbl || '_deployment_guard', tbl);
    END IF;
  END LOOP;
END $$;

ALTER TABLE token_usage_event
  ADD COLUMN IF NOT EXISTS pricing_status varchar(16) NOT NULL DEFAULT 'legacy',
  ADD COLUMN IF NOT EXISTS pricing_source varchar(32) NOT NULL DEFAULT 'none',
  ADD COLUMN IF NOT EXISTS pricing_as_of timestamptz,
  ADD COLUMN IF NOT EXISTS pricing_rates jsonb,
  ADD COLUMN IF NOT EXISTS currency varchar(3) NOT NULL DEFAULT 'USD',
  ADD COLUMN IF NOT EXISTS measurement_source varchar(16) NOT NULL DEFAULT 'unavailable',
  ADD COLUMN IF NOT EXISTS occurred_at timestamptz,
  ADD COLUMN IF NOT EXISTS reservation_id uuid;
--> statement-breakpoint
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = 'token_usage_event'::regclass AND conname = 'token_usage_event_pricing_status_check') THEN
    ALTER TABLE token_usage_event ADD CONSTRAINT token_usage_event_pricing_status_check CHECK (pricing_status IN ('priced', 'free', 'unpriced', 'legacy'));
  END IF;
END $$;
--> statement-breakpoint
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = 'token_usage_event'::regclass AND conname = 'token_usage_event_measurement_check') THEN
    ALTER TABLE token_usage_event ADD CONSTRAINT token_usage_event_measurement_check CHECK (measurement_source IN ('reported', 'estimated', 'unavailable'));
  END IF;
END $$;
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS token_usage_event_reservation_idx ON token_usage_event(tenant_id, user_id, reservation_id) WHERE reservation_id IS NOT NULL;
--> statement-breakpoint
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'token_usage_daily' AND column_name = 'unpriced_request_count') THEN
    ALTER TABLE token_usage_daily ADD COLUMN unpriced_request_count integer NOT NULL DEFAULT 0;
    UPDATE token_usage_daily SET unpriced_request_count = request_count;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'token_usage_daily' AND column_name = 'estimated_request_count') THEN
    ALTER TABLE token_usage_daily ADD COLUMN estimated_request_count integer NOT NULL DEFAULT 0;
    UPDATE token_usage_daily SET estimated_request_count = request_count;
  END IF;
END $$;
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS token_limit_reservation (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenant(id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES "user"(id) ON DELETE CASCADE,
  department_id uuid REFERENCES department(id) ON DELETE SET NULL,
  request_id uuid NOT NULL,
  provider varchar(128) NOT NULL,
  model varchar(256) NOT NULL,
  status varchar(16) NOT NULL DEFAULT 'reserved' CHECK (status IN ('reserved', 'settled')),
  reserved_input_tokens bigint NOT NULL CHECK (reserved_input_tokens >= 0),
  reserved_output_tokens bigint NOT NULL CHECK (reserved_output_tokens >= 0),
  reserved_cost_micro_cents bigint CHECK (reserved_cost_micro_cents >= 0),
  actual_input_tokens bigint CHECK (actual_input_tokens >= 0),
  actual_output_tokens bigint CHECK (actual_output_tokens >= 0),
  actual_cost_micro_cents bigint CHECK (actual_cost_micro_cents >= 0),
  pricing_rates jsonb,
  pricing_source varchar(32) NOT NULL DEFAULT 'none',
  created_at timestamptz NOT NULL DEFAULT now(),
  settled_at timestamptz,
  CONSTRAINT token_limit_reservation_settlement_check CHECK ((status = 'reserved' AND settled_at IS NULL) OR (status = 'settled' AND settled_at IS NOT NULL AND actual_input_tokens IS NOT NULL AND actual_output_tokens IS NOT NULL))
);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS token_limit_reservation_request_uniq ON token_limit_reservation(tenant_id, user_id, request_id);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS token_limit_reservation_user_time_idx ON token_limit_reservation(tenant_id, user_id, created_at);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS token_limit_reservation_department_time_idx ON token_limit_reservation(tenant_id, department_id, created_at);
--> statement-breakpoint
ALTER TABLE token_limit_reservation ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE token_limit_reservation FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_policy WHERE polrelid = 'token_limit_reservation'::regclass AND polname = 'token_limit_reservation_tenant_isolation') THEN
    CREATE POLICY token_limit_reservation_tenant_isolation ON token_limit_reservation FOR ALL
    USING (ellmgate_tenant_rls_check(tenant_id)) WITH CHECK (ellmgate_tenant_rls_check(tenant_id));
  END IF;
END $$;
--> statement-breakpoint
ALTER TABLE gateway_budget_reservation
  ADD COLUMN IF NOT EXISTS pricing_rates jsonb,
  ADD COLUMN IF NOT EXISTS pricing_source varchar(32) NOT NULL DEFAULT 'none';
--> statement-breakpoint
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_policy WHERE polrelid = 'token_limit_reservation'::regclass AND polname = 'token_limit_reservation_deployment_guard') THEN
    CREATE POLICY token_limit_reservation_deployment_guard ON token_limit_reservation AS RESTRICTIVE FOR ALL
    USING (telemetry_deployment_check(tenant_id)) WITH CHECK (telemetry_deployment_check(tenant_id));
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_policy WHERE polrelid = 'gateway_budget_reservation'::regclass AND polname = 'gateway_budget_reservation_deployment_guard') THEN
    CREATE POLICY gateway_budget_reservation_deployment_guard ON gateway_budget_reservation AS RESTRICTIVE FOR ALL
    USING (telemetry_deployment_check(tenant_id)) WITH CHECK (telemetry_deployment_check(tenant_id));
  END IF;
END $$;

CREATE TABLE IF NOT EXISTS "gateway_budget_reservation" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "tenant_id" uuid NOT NULL REFERENCES "tenant"("id") ON DELETE CASCADE,
  "integration_access_key_id" uuid NOT NULL REFERENCES "integration_access_key"("id") ON DELETE CASCADE,
  "request_id" uuid NOT NULL,
  "provider" varchar(128) NOT NULL,
  "model" varchar(256) NOT NULL,
  "status" text NOT NULL DEFAULT 'reserved',
  "reserved_input_tokens" bigint,
  "reserved_output_tokens" bigint,
  "reserved_cost_micro_cents" bigint,
  "requires_output_bound" boolean NOT NULL DEFAULT false,
  "actual_input_tokens" bigint,
  "actual_output_tokens" bigint,
  "actual_cost_micro_cents" bigint,
  "input_usd_per_million" numeric,
  "output_usd_per_million" numeric,
  "created_at" timestamptz NOT NULL DEFAULT now(),
  "settled_at" timestamptz,
  CONSTRAINT "gateway_budget_reservation_status_check" CHECK ("status" IN ('reserved', 'settled')),
  CONSTRAINT "gateway_budget_reservation_nonnegative_check" CHECK (
    ("reserved_input_tokens" IS NULL OR "reserved_input_tokens" >= 0)
    AND ("reserved_output_tokens" IS NULL OR "reserved_output_tokens" >= 0)
    AND ("reserved_cost_micro_cents" IS NULL OR "reserved_cost_micro_cents" >= 0)
    AND ("actual_input_tokens" IS NULL OR "actual_input_tokens" >= 0)
    AND ("actual_output_tokens" IS NULL OR "actual_output_tokens" >= 0)
    AND ("actual_cost_micro_cents" IS NULL OR "actual_cost_micro_cents" >= 0)
    AND ("input_usd_per_million" IS NULL OR "input_usd_per_million" >= 0)
    AND ("output_usd_per_million" IS NULL OR "output_usd_per_million" >= 0)
  ),
  CONSTRAINT "gateway_budget_reservation_settlement_check" CHECK (
    ("status" = 'reserved' AND "settled_at" IS NULL)
    OR ("status" = 'settled' AND "settled_at" IS NOT NULL)
  )
);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "gateway_budget_reservation_request_uniq"
  ON "gateway_budget_reservation" ("tenant_id", "integration_access_key_id", "request_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "gateway_budget_reservation_scope_time_idx"
  ON "gateway_budget_reservation" ("tenant_id", "integration_access_key_id", "created_at");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "gateway_budget_reservation_tenant_time_idx"
  ON "gateway_budget_reservation" ("tenant_id", "created_at");
--> statement-breakpoint
ALTER TABLE "gateway_budget_reservation" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "gateway_budget_reservation" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
DO $$ BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_policy
    WHERE polrelid = 'public.gateway_budget_reservation'::regclass
      AND polname = 'gateway_budget_reservation_tenant_isolation'
  ) THEN
    CREATE POLICY "gateway_budget_reservation_tenant_isolation" ON "gateway_budget_reservation"
    FOR ALL USING ("ellmgate_tenant_rls_check"("tenant_id"))
    WITH CHECK ("ellmgate_tenant_rls_check"("tenant_id"));
  END IF;
END $$;

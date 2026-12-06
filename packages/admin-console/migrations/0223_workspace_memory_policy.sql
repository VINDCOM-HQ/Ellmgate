CREATE TABLE IF NOT EXISTS "memory_policy" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "tenant_id" uuid NOT NULL REFERENCES "tenant"("id") ON DELETE CASCADE,
  "enabled" boolean NOT NULL DEFAULT false,
  "retention_days" integer NOT NULL DEFAULT 0,
  "max_facts_per_workspace" integer NOT NULL DEFAULT 0,
  "disallowed_halls" jsonb NOT NULL DEFAULT '[]'::jsonb,
  "digest_tokens" smallint NOT NULL DEFAULT 200,
  "created_at" timestamptz NOT NULL DEFAULT now(),
  "updated_at" timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT "memory_policy_tenant_uniq" UNIQUE ("tenant_id")
);
--> statement-breakpoint

DO $mig$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'memory_policy_values_check') THEN
    ALTER TABLE "memory_policy" ADD CONSTRAINT "memory_policy_values_check"
      CHECK (
        "retention_days" BETWEEN 0 AND 3650
        AND "max_facts_per_workspace" BETWEEN 0 AND 100000
        AND "digest_tokens" BETWEEN 0 AND 2000
        AND jsonb_typeof("disallowed_halls") = 'array'
        AND jsonb_array_length("disallowed_halls") <= 64
      );
  END IF;
END
$mig$;
--> statement-breakpoint

ALTER TABLE "memory_policy" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "memory_policy" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint

DO $mig$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_policies WHERE tablename = 'memory_policy' AND policyname = 'memory_policy_tenant_isolation'
  ) THEN
    CREATE POLICY "memory_policy_tenant_isolation" ON "memory_policy"
      FOR ALL
      USING ("ellmgate_tenant_rls_check"("tenant_id"))
      WITH CHECK ("ellmgate_tenant_rls_check"("tenant_id"));
  END IF;
END
$mig$;

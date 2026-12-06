ALTER TABLE "web_search_policy"
  ADD COLUMN IF NOT EXISTS "enforcement" varchar(20) NOT NULL DEFAULT 'enforce';
--> statement-breakpoint

ALTER TABLE "web_search_policy"
  ADD COLUMN IF NOT EXISTS "record_search_terms" boolean NOT NULL DEFAULT false;
--> statement-breakpoint

DO $mig$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'web_search_policy_enforcement_check'
  ) THEN
    ALTER TABLE "web_search_policy"
      ADD CONSTRAINT "web_search_policy_enforcement_check"
      CHECK ("enforcement" IN ('enforce', 'observe'));
  END IF;
END
$mig$;
--> statement-breakpoint

CREATE TABLE IF NOT EXISTS "web_access_event" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "tenant_id" uuid NOT NULL REFERENCES "tenant"("id") ON DELETE CASCADE,
  "occurred_at" timestamptz NOT NULL,
  "user_subject" text NOT NULL,
  "kind" text NOT NULL,
  "outcome" text NOT NULL,
  "host" text,
  "query" text,
  "category" text,
  "result_count" integer,
  "withheld_count" integer,
  "detail" text,
  "created_at" timestamptz NOT NULL DEFAULT now()
);
--> statement-breakpoint

DO $mig$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'web_access_event_kind_check') THEN
    ALTER TABLE "web_access_event" ADD CONSTRAINT "web_access_event_kind_check"
      CHECK ("kind" IN ('search', 'fetch', 'shell_egress', 'mcp'));
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'web_access_event_outcome_check') THEN
    ALTER TABLE "web_access_event" ADD CONSTRAINT "web_access_event_outcome_check"
      CHECK ("outcome" IN ('allowed', 'blocked', 'would_block', 'error'));
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'web_access_event_category_check') THEN
    ALTER TABLE "web_access_event" ADD CONSTRAINT "web_access_event_category_check"
      CHECK ("category" IS NULL OR "category" IN ('general', 'news', 'science', 'it'));
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'web_access_event_counts_check') THEN
    ALTER TABLE "web_access_event" ADD CONSTRAINT "web_access_event_counts_check"
      CHECK (
        ("result_count" IS NULL OR "result_count" >= 0)
        AND ("withheld_count" IS NULL OR "withheld_count" >= 0)
      );
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'web_access_event_lengths_check') THEN
    ALTER TABLE "web_access_event" ADD CONSTRAINT "web_access_event_lengths_check"
      CHECK (
        char_length("user_subject") <= 256
        AND ("host" IS NULL OR char_length("host") <= 253)
        AND ("query" IS NULL OR char_length("query") <= 500)
        AND ("detail" IS NULL OR char_length("detail") <= 200)
      );
  END IF;
END
$mig$;
--> statement-breakpoint

CREATE INDEX IF NOT EXISTS "web_access_event_tenant_time_idx" ON "web_access_event" ("tenant_id", "occurred_at" DESC);
--> statement-breakpoint

ALTER TABLE "web_access_event" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "web_access_event" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint

DO $mig$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_policies WHERE tablename = 'web_access_event' AND policyname = 'web_access_event_tenant_isolation'
  ) THEN
    CREATE POLICY "web_access_event_tenant_isolation" ON "web_access_event"
      FOR ALL
      USING ("ellmgate_tenant_rls_check"("tenant_id"))
      WITH CHECK ("ellmgate_tenant_rls_check"("tenant_id"));
  END IF;
END
$mig$;

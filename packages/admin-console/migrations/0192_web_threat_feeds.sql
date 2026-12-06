CREATE TABLE IF NOT EXISTS "web_threat_feed" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "tenant_id" uuid NOT NULL REFERENCES "tenant"("id") ON DELETE CASCADE,
  "name" text NOT NULL,
  "url" text NOT NULL,
  "format" text NOT NULL DEFAULT 'domains',
  "enabled" boolean NOT NULL DEFAULT true,
  "auto_activate" boolean NOT NULL DEFAULT false,
  "refresh_minutes" integer NOT NULL DEFAULT 1440,
  "last_fetched_at" timestamptz,
  "last_status" text NOT NULL DEFAULT 'never',
  "last_error" text,
  "last_sha256" text,
  "last_invalid_lines" integer NOT NULL DEFAULT 0,
  "active_sha256" text,
  "pending_sha256" text,
  "active_entry_count" integer NOT NULL DEFAULT 0,
  "pending_entry_count" integer NOT NULL DEFAULT 0,
  "pending_diff" jsonb,
  "activated_at" timestamptz,
  "created_at" timestamptz NOT NULL DEFAULT now(),
  "updated_at" timestamptz NOT NULL DEFAULT now()
);
--> statement-breakpoint

DO $mig$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'web_threat_feed_format_check') THEN
    ALTER TABLE "web_threat_feed" ADD CONSTRAINT "web_threat_feed_format_check"
      CHECK ("format" IN ('domains', 'hosts'));
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'web_threat_feed_status_check') THEN
    ALTER TABLE "web_threat_feed" ADD CONSTRAINT "web_threat_feed_status_check"
      CHECK ("last_status" IN ('never', 'ok', 'unchanged', 'error'));
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'web_threat_feed_refresh_check') THEN
    ALTER TABLE "web_threat_feed" ADD CONSTRAINT "web_threat_feed_refresh_check"
      CHECK ("refresh_minutes" BETWEEN 60 AND 10080);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'web_threat_feed_counts_check') THEN
    ALTER TABLE "web_threat_feed" ADD CONSTRAINT "web_threat_feed_counts_check"
      CHECK (
        "active_entry_count" >= 0
        AND "pending_entry_count" >= 0
        AND "last_invalid_lines" >= 0
      );
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'web_threat_feed_values_check') THEN
    ALTER TABLE "web_threat_feed" ADD CONSTRAINT "web_threat_feed_values_check"
      CHECK (
        char_length("name") BETWEEN 1 AND 120
        AND char_length("url") BETWEEN 9 AND 2048
        AND "url" LIKE 'https://%'
        AND ("last_error" IS NULL OR char_length("last_error") <= 500)
        AND ("last_sha256" IS NULL OR "last_sha256" ~ '^[0-9a-f]{64}$')
        AND ("active_sha256" IS NULL OR "active_sha256" ~ '^[0-9a-f]{64}$')
        AND ("pending_sha256" IS NULL OR "pending_sha256" ~ '^[0-9a-f]{64}$')
      );
  END IF;
END
$mig$;
--> statement-breakpoint

CREATE INDEX IF NOT EXISTS "web_threat_feed_tenant_idx" ON "web_threat_feed" ("tenant_id", "created_at");
--> statement-breakpoint

CREATE TABLE IF NOT EXISTS "web_threat_feed_pack" (
  "tenant_id" uuid NOT NULL REFERENCES "tenant"("id") ON DELETE CASCADE,
  "sha256" text NOT NULL,
  "kind" text NOT NULL,
  "bytes" bytea NOT NULL,
  "entry_count" integer NOT NULL,
  "is_active" boolean NOT NULL DEFAULT false,
  "created_at" timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY ("tenant_id", "kind", "sha256")
);
--> statement-breakpoint

DO $mig$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'web_threat_feed_pack_values_check') THEN
    ALTER TABLE "web_threat_feed_pack" ADD CONSTRAINT "web_threat_feed_pack_values_check"
      CHECK (
        "sha256" ~ '^[0-9a-f]{64}$'
        AND "kind" IN ('feed', 'combined')
        AND "entry_count" >= 0
        AND octet_length("bytes") <= 33554432
        AND (NOT "is_active" OR "kind" = 'combined')
      );
  END IF;
END
$mig$;
--> statement-breakpoint

CREATE UNIQUE INDEX IF NOT EXISTS "web_threat_feed_pack_one_active_idx"
  ON "web_threat_feed_pack" ("tenant_id") WHERE "is_active";
--> statement-breakpoint

ALTER TABLE "web_threat_feed" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "web_threat_feed" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "web_threat_feed_pack" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "web_threat_feed_pack" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint

DO $mig$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_policies WHERE tablename = 'web_threat_feed' AND policyname = 'web_threat_feed_tenant_isolation'
  ) THEN
    CREATE POLICY "web_threat_feed_tenant_isolation" ON "web_threat_feed"
      FOR ALL
      USING ("ellmgate_tenant_rls_check"("tenant_id"))
      WITH CHECK ("ellmgate_tenant_rls_check"("tenant_id"));
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM pg_policies
    WHERE tablename = 'web_threat_feed_pack' AND policyname = 'web_threat_feed_pack_tenant_isolation'
  ) THEN
    CREATE POLICY "web_threat_feed_pack_tenant_isolation" ON "web_threat_feed_pack"
      FOR ALL
      USING ("ellmgate_tenant_rls_check"("tenant_id"))
      WITH CHECK ("ellmgate_tenant_rls_check"("tenant_id"));
  END IF;
END
$mig$;

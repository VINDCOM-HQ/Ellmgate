ALTER TABLE "memory_config"
  ADD COLUMN IF NOT EXISTS "compaction_threshold_percent" smallint,
  ADD COLUMN IF NOT EXISTS "compaction_model_provider" varchar(128),
  ADD COLUMN IF NOT EXISTS "compaction_model_id" varchar(255),
  ADD COLUMN IF NOT EXISTS "local_session_retention_days" integer,
  ADD COLUMN IF NOT EXISTS "gateway_session_retention_days" integer;
--> statement-breakpoint

DO $mig$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'memory_config_context_policy_check') THEN
    ALTER TABLE "memory_config" ADD CONSTRAINT "memory_config_context_policy_check"
      CHECK (
        ("compaction_threshold_percent" IS NULL OR "compaction_threshold_percent" BETWEEN 50 AND 95)
        AND (
          ("compaction_model_provider" IS NULL AND "compaction_model_id" IS NULL)
          OR ("compaction_model_provider" IS NOT NULL AND "compaction_model_id" IS NOT NULL)
        )
        AND ("local_session_retention_days" IS NULL OR "local_session_retention_days" BETWEEN 1 AND 3650)
        AND ("gateway_session_retention_days" IS NULL OR "gateway_session_retention_days" BETWEEN 1 AND 3650)
      );
  END IF;
END
$mig$;

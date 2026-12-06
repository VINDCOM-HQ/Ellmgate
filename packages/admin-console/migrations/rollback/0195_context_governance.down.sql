ALTER TABLE "memory_config" DROP CONSTRAINT IF EXISTS "memory_config_context_policy_check";
--> statement-breakpoint

ALTER TABLE "memory_config"
  DROP COLUMN IF EXISTS "compaction_threshold_percent",
  DROP COLUMN IF EXISTS "compaction_model_provider",
  DROP COLUMN IF EXISTS "compaction_model_id",
  DROP COLUMN IF EXISTS "local_session_retention_days",
  DROP COLUMN IF EXISTS "gateway_session_retention_days";
--> statement-breakpoint

DELETE FROM "__migrations" WHERE "name" = '0195_context_governance';

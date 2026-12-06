ALTER TABLE "advisor_config" ADD COLUMN IF NOT EXISTS "high_risk_tools" jsonb NOT NULL DEFAULT '[]'::jsonb;

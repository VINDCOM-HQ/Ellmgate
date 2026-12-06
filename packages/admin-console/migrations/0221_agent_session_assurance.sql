ALTER TABLE "tenant" ADD COLUMN IF NOT EXISTS "agent_session_assurance" varchar(16);
--> statement-breakpoint
ALTER TABLE "tenant" ADD COLUMN IF NOT EXISTS "agent_session_assurance_observed_at" timestamptz;
--> statement-breakpoint
ALTER TABLE "tenant" ADD COLUMN IF NOT EXISTS "agent_session_assurance_pinned" boolean NOT NULL DEFAULT false;
--> statement-breakpoint
ALTER TABLE "tenant" ADD COLUMN IF NOT EXISTS "agent_session_assurance_pending" jsonb;
--> statement-breakpoint
DO $mig$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'tenant_agent_session_assurance_check') THEN
    ALTER TABLE "tenant" ADD CONSTRAINT "tenant_agent_session_assurance_check"
      CHECK ("agent_session_assurance" IS NULL OR "agent_session_assurance" IN ('idp_auth_time', 'engine_tracked'));
  END IF;
END
$mig$;

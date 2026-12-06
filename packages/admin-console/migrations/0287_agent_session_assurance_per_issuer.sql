ALTER TABLE "tenant" ADD COLUMN IF NOT EXISTS "agent_session_assurance_issuers" jsonb NOT NULL DEFAULT '{}'::jsonb;
--> statement-breakpoint
ALTER TABLE "tenant" ADD COLUMN IF NOT EXISTS "agent_session_assurance_pinned_issuer" text;
--> statement-breakpoint
DO $mig$
BEGIN
  IF EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'tenant' AND column_name = 'agent_session_assurance'
  ) THEN
    EXECUTE $sql$
      UPDATE "tenant"
      SET "agent_session_assurance_issuers" = jsonb_build_object(
        'local',
        jsonb_build_object(
          'level', "agent_session_assurance",
          'pending', NULL,
          'observedAt', floor(extract(epoch FROM coalesce("agent_session_assurance_observed_at", now())) * 1000)::bigint
        )
      )
      WHERE "agent_session_assurance" IN ('idp_auth_time', 'engine_tracked')
        AND "agent_session_assurance_issuers" = '{}'::jsonb
    $sql$;
  END IF;
END
$mig$;
--> statement-breakpoint
DO $mig$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'tenant_agent_session_assurance_issuers_check') THEN
    ALTER TABLE "tenant" ADD CONSTRAINT "tenant_agent_session_assurance_issuers_check"
      CHECK (jsonb_typeof("agent_session_assurance_issuers") = 'object');
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'tenant_agent_session_assurance_pinned_issuer_check') THEN
    ALTER TABLE "tenant" ADD CONSTRAINT "tenant_agent_session_assurance_pinned_issuer_check"
      CHECK ("agent_session_assurance_pinned_issuer" IS NULL OR length("agent_session_assurance_pinned_issuer") BETWEEN 1 AND 512);
  END IF;
END
$mig$;
--> statement-breakpoint
ALTER TABLE "tenant" DROP CONSTRAINT IF EXISTS "tenant_agent_session_assurance_check";
--> statement-breakpoint
ALTER TABLE "tenant" DROP COLUMN IF EXISTS "agent_session_assurance_pending";
--> statement-breakpoint
ALTER TABLE "tenant" DROP COLUMN IF EXISTS "agent_session_assurance_observed_at";
--> statement-breakpoint
ALTER TABLE "tenant" DROP COLUMN IF EXISTS "agent_session_assurance";

ALTER TABLE "tenant" ADD COLUMN IF NOT EXISTS "agent_session_assurance" varchar(16);
ALTER TABLE "tenant" ADD COLUMN IF NOT EXISTS "agent_session_assurance_observed_at" timestamptz;
ALTER TABLE "tenant" ADD COLUMN IF NOT EXISTS "agent_session_assurance_pending" jsonb;
UPDATE "tenant"
SET "agent_session_assurance" = "agent_session_assurance_issuers"->'local'->>'level',
    "agent_session_assurance_observed_at" = now()
WHERE "agent_session_assurance_issuers"->'local'->>'level' IN ('idp_auth_time', 'engine_tracked');
DO $mig$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'tenant_agent_session_assurance_check') THEN
    ALTER TABLE "tenant" ADD CONSTRAINT "tenant_agent_session_assurance_check"
      CHECK ("agent_session_assurance" IS NULL OR "agent_session_assurance" IN ('idp_auth_time', 'engine_tracked'));
  END IF;
END
$mig$;
ALTER TABLE "tenant" DROP CONSTRAINT IF EXISTS "tenant_agent_session_assurance_pinned_issuer_check";
ALTER TABLE "tenant" DROP CONSTRAINT IF EXISTS "tenant_agent_session_assurance_issuers_check";
ALTER TABLE "tenant" DROP COLUMN IF EXISTS "agent_session_assurance_pinned_issuer";
ALTER TABLE "tenant" DROP COLUMN IF EXISTS "agent_session_assurance_issuers";
DELETE FROM __migrations WHERE name = '0287_agent_session_assurance_per_issuer';

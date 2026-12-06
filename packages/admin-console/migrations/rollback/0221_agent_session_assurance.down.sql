ALTER TABLE "tenant" DROP CONSTRAINT IF EXISTS "tenant_agent_session_assurance_check";
ALTER TABLE "tenant" DROP COLUMN IF EXISTS "agent_session_assurance_pending";
ALTER TABLE "tenant" DROP COLUMN IF EXISTS "agent_session_assurance_pinned";
ALTER TABLE "tenant" DROP COLUMN IF EXISTS "agent_session_assurance_observed_at";
ALTER TABLE "tenant" DROP COLUMN IF EXISTS "agent_session_assurance";
DELETE FROM __migrations WHERE name = '0221_agent_session_assurance';

-- Add machine_upn column to agent_registration for storing the Windows UPN
-- of the machine user running the agent (e.g. john@contoso.com)
ALTER TABLE "agent_registration" ADD COLUMN IF NOT EXISTS "machine_upn" varchar(255) DEFAULT null;

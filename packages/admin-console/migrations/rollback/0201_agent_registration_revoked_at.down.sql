DROP INDEX IF EXISTS "agent_reg_revoked_idx";
--> statement-breakpoint
ALTER TABLE IF EXISTS "agent_registration" DROP CONSTRAINT IF EXISTS "agent_registration_revoked_by_user_id_fk";
--> statement-breakpoint
ALTER TABLE IF EXISTS "agent_registration" DROP COLUMN IF EXISTS "revoked_by";
--> statement-breakpoint
ALTER TABLE IF EXISTS "agent_registration" DROP COLUMN IF EXISTS "revoked_at";
--> statement-breakpoint
DELETE FROM "__migrations" WHERE "name" = '0201_agent_registration_revoked_at';

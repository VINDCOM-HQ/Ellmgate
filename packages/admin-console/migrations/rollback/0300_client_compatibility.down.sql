DROP TABLE IF EXISTS "client_compatibility_signal";
--> statement-breakpoint
ALTER TABLE IF EXISTS "agent_registration" DROP CONSTRAINT IF EXISTS "agent_registration_config_contract_range";
--> statement-breakpoint
ALTER TABLE IF EXISTS "agent_registration" DROP CONSTRAINT IF EXISTS "agent_registration_config_status_shape";
--> statement-breakpoint
ALTER TABLE IF EXISTS "agent_registration" DROP COLUMN IF EXISTS "config_contract";
--> statement-breakpoint
ALTER TABLE IF EXISTS "agent_registration" DROP COLUMN IF EXISTS "config_status";
--> statement-breakpoint
DELETE FROM "__migrations" WHERE "name" = '0300_client_compatibility';

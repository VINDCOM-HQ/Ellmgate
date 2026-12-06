DROP TABLE IF EXISTS "gateway_device_heartbeat";
--> statement-breakpoint
DROP INDEX IF EXISTS "audit_tenant_action_created_idx";
--> statement-breakpoint
DELETE FROM "__migrations" WHERE "name" = '0230_gateway_device_heartbeat';

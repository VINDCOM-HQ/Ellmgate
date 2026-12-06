DROP INDEX IF EXISTS "gateway_device_heartbeat_last_seen_idx";
--> statement-breakpoint
ALTER TABLE "gateway_device_heartbeat" DROP COLUMN IF EXISTS "window_end";
--> statement-breakpoint
DELETE FROM "__migrations" WHERE "name" = '0234_gateway_heartbeat_window_end';

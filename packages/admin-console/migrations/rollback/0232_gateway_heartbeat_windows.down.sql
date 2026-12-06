ALTER TABLE "gateway_device_heartbeat" RENAME CONSTRAINT "gateway_device_heartbeat_tenant_id_instance_id_window_start_pk" TO "gateway_device_heartbeat_tenant_id_instance_id_bucket_start_pk";
--> statement-breakpoint
ALTER TABLE "gateway_device_heartbeat" RENAME COLUMN "window_start" TO "bucket_start";
--> statement-breakpoint
DELETE FROM "__migrations" WHERE "name" = '0232_gateway_heartbeat_windows';

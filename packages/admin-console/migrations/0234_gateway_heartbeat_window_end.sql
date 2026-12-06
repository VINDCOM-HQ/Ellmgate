ALTER TABLE "gateway_device_heartbeat" ADD COLUMN IF NOT EXISTS "window_end" timestamp with time zone;
--> statement-breakpoint
UPDATE "gateway_device_heartbeat" SET "window_end" = "last_seen_at" WHERE "window_end" IS NULL;
--> statement-breakpoint
ALTER TABLE "gateway_device_heartbeat" ALTER COLUMN "window_end" SET DEFAULT now();
--> statement-breakpoint
ALTER TABLE "gateway_device_heartbeat" ALTER COLUMN "window_end" SET NOT NULL;
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "gateway_device_heartbeat_last_seen_idx" ON "gateway_device_heartbeat" ("last_seen_at");

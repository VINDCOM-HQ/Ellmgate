ALTER TABLE "agent_registration" ADD COLUMN "session_count" integer NOT NULL DEFAULT 0;
--> statement-breakpoint
ALTER TABLE "agent_registration" ADD COLUMN "uptime_seconds" integer NOT NULL DEFAULT 0;
--> statement-breakpoint
ALTER TABLE "tenant" ADD COLUMN "config_ttl_hours" integer NOT NULL DEFAULT 72;
--> statement-breakpoint
ALTER TABLE "tenant" ADD COLUMN "config_signing_secret" varchar(128) NOT NULL DEFAULT gen_random_uuid();

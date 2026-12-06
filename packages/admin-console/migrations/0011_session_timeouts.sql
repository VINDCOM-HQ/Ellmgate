ALTER TABLE "tenant" ADD COLUMN "console_idle_timeout_minutes" integer NOT NULL DEFAULT 30;
ALTER TABLE "tenant" ADD COLUMN "console_absolute_timeout_hours" integer NOT NULL DEFAULT 8;
ALTER TABLE "tenant" ADD COLUMN "agent_idle_timeout_minutes" integer NOT NULL DEFAULT 60;
ALTER TABLE "tenant" ADD COLUMN "agent_absolute_timeout_hours" integer NOT NULL DEFAULT 24;

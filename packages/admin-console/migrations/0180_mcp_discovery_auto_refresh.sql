ALTER TABLE "mcp_server_discovery" ADD COLUMN IF NOT EXISTS "consecutive_failure_count" integer NOT NULL DEFAULT 0;
--> statement-breakpoint

ALTER TABLE "mcp_server_discovery" ADD COLUMN IF NOT EXISTS "next_attempt_at" timestamptz;
--> statement-breakpoint

DO $mig$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'mcp_server_discovery_failure_count_check'
      AND conrelid = 'public.mcp_server_discovery'::regclass
  ) THEN
    ALTER TABLE "mcp_server_discovery" ADD CONSTRAINT "mcp_server_discovery_failure_count_check" CHECK (
      "consecutive_failure_count" >= 0
    );
  END IF;
END $mig$;
--> statement-breakpoint

CREATE INDEX IF NOT EXISTS "mcp_server_discovery_next_attempt_idx" ON "mcp_server_discovery" ("next_attempt_at");

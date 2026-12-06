CREATE TABLE IF NOT EXISTS "__migration_marker" (
  "marker" text PRIMARY KEY,
  "applied_at" timestamptz NOT NULL DEFAULT now()
);
--> statement-breakpoint

DO $mig$
BEGIN
  IF EXISTS (SELECT 1 FROM "__migration_marker" WHERE "marker" = '0178_mcp_server_presence_is_approval') THEN
    RETURN;
  END IF;

  PERFORM set_config('app.rls_bypass', 'true', true);

  UPDATE "mcp_server"
  SET "approval_state" = 'approved'
  WHERE "approval_state" IN ('draft', 'pending_approval')
    AND "approval_state" <> 'archived';

  INSERT INTO "__migration_marker" ("marker") VALUES ('0178_mcp_server_presence_is_approval');
END $mig$;
--> statement-breakpoint

DO $mig$
BEGIN
  IF EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'mcp_server_approval_state_check'
      AND conrelid = 'public.mcp_server'::regclass
      AND pg_get_constraintdef(oid) LIKE '%pending_approval%'
  ) THEN
    ALTER TABLE "mcp_server" DROP CONSTRAINT "mcp_server_approval_state_check";
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'mcp_server_approval_state_check' AND conrelid = 'public.mcp_server'::regclass
  ) THEN
    ALTER TABLE "mcp_server" ADD CONSTRAINT "mcp_server_approval_state_check" CHECK (
      "approval_state" IN ('draft', 'approved', 'suspended', 'archived')
    );
  END IF;
END $mig$;
--> statement-breakpoint

ALTER TABLE "mcp_server" ALTER COLUMN "approval_state" SET DEFAULT 'approved';

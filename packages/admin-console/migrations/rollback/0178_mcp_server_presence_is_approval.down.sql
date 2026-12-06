ALTER TABLE "mcp_server" ALTER COLUMN "approval_state" SET DEFAULT 'draft';
--> statement-breakpoint

DO $rollback$
BEGIN
  IF EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'mcp_server_approval_state_check'
      AND conrelid = 'public.mcp_server'::regclass
      AND pg_get_constraintdef(oid) NOT LIKE '%pending_approval%'
  ) THEN
    ALTER TABLE "mcp_server" DROP CONSTRAINT "mcp_server_approval_state_check";
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'mcp_server_approval_state_check' AND conrelid = 'public.mcp_server'::regclass
  ) THEN
    ALTER TABLE "mcp_server" ADD CONSTRAINT "mcp_server_approval_state_check" CHECK (
      "approval_state" IN ('draft', 'pending_approval', 'approved', 'suspended', 'archived')
    );
  END IF;
END $rollback$;
--> statement-breakpoint

DELETE FROM "__migration_marker" WHERE "marker" = '0178_mcp_server_presence_is_approval';
--> statement-breakpoint

DELETE FROM "__migrations" WHERE "name" = '0178_mcp_server_presence_is_approval';

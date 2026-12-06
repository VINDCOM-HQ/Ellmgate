DROP TRIGGER IF EXISTS "audit_trail_chain_link" ON "audit_trail";
--> statement-breakpoint
DROP TRIGGER IF EXISTS "audit_trail_chain_prune" ON "audit_trail";
--> statement-breakpoint
DROP FUNCTION IF EXISTS audit_trail_chain_link();
--> statement-breakpoint
DROP FUNCTION IF EXISTS audit_trail_chain_prune();
--> statement-breakpoint
DROP FUNCTION IF EXISTS audit_chain_row_hash(bigint, varchar, uuid, uuid, uuid, varchar, varchar, varchar, uuid, jsonb, varchar, timestamptz, varchar, varchar);
--> statement-breakpoint
DROP FUNCTION IF EXISTS audit_chain_genesis_hash(uuid);
--> statement-breakpoint
DROP FUNCTION IF EXISTS audit_chain_field(text);
--> statement-breakpoint
DROP TABLE IF EXISTS "audit_chain_head";
--> statement-breakpoint
DO $mig$
BEGIN
  IF to_regclass('public.audit_agent_pep_seq_uidx') IS NULL THEN
    BEGIN
      CREATE UNIQUE INDEX "audit_agent_pep_seq_uidx"
        ON "audit_trail" ("tenant_id", (details ->> 'deviceId'), ((details ->> 'sequence')::bigint))
        WHERE "resource" = 'agent_pep';
    EXCEPTION WHEN unique_violation THEN
      RAISE NOTICE 'audit_agent_pep_seq_uidx not restored: rows from different actors share a device sequence';
    END;
  END IF;
END
$mig$;
--> statement-breakpoint
DROP INDEX IF EXISTS "audit_agent_pep_actor_seq_uidx";
--> statement-breakpoint
DROP INDEX IF EXISTS "audit_chain_seq_uidx";
--> statement-breakpoint
ALTER TABLE "audit_trail" DROP COLUMN IF EXISTS "signed_at";
--> statement-breakpoint
ALTER TABLE "audit_trail" DROP COLUMN IF EXISTS "signature";
--> statement-breakpoint
ALTER TABLE "audit_trail" DROP COLUMN IF EXISTS "row_hash";
--> statement-breakpoint
ALTER TABLE "audit_trail" DROP COLUMN IF EXISTS "prev_hash";
--> statement-breakpoint
ALTER TABLE "audit_trail" DROP COLUMN IF EXISTS "chain_seq";
--> statement-breakpoint
DELETE FROM "__migrations" WHERE "name" = '0208_audit_trail_hash_chain';

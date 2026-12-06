-- Render signing-secret key material unreadable at rest and make audit_trail append-only.
--
-- PCI DSS 4.0.1 Req 3.5 / 3.5.1 / 3.3.1: stored key material must be rendered
--   unreadable. The tenant table previously DEFAULTed config_signing_secret and
--   audit_signing_key to plaintext hex via gen_random_bytes / gen_random_uuid,
--   so every INSERT minted a plaintext root key in a DB column (CWE-312 / CWE-321).
-- PCI DSS 4.0.1 Req 10.5: audit-trail records must be tamper-evident / append-only.
-- OWASP ASVS V6.4.1 / V6.4.2 / V8.3.
--
-- Ordering contract (load-bearing): this DDL only removes the auto-minting
-- DEFAULTs and NOT NULL constraints. It does NOT blank existing plaintext.
-- The application-layer backfill (encryptLegacyPlaintext) encrypts any residual
-- plaintext into the *_enc columns FIRST, then blanks the plaintext columns.
-- Removing NOT NULL here is what lets that purge write '' / NULL safely.

-- 1. config_signing_secret: stop auto-minting plaintext; allow blanking after backfill.
ALTER TABLE tenant ALTER COLUMN config_signing_secret DROP DEFAULT;
--> statement-breakpoint
ALTER TABLE tenant ALTER COLUMN config_signing_secret DROP NOT NULL;
--> statement-breakpoint

-- 2. audit_signing_key: same treatment + add encrypted column.
ALTER TABLE tenant ADD COLUMN IF NOT EXISTS audit_signing_key_enc TEXT;
--> statement-breakpoint
ALTER TABLE tenant ALTER COLUMN audit_signing_key DROP DEFAULT;
--> statement-breakpoint
ALTER TABLE tenant ALTER COLUMN audit_signing_key DROP NOT NULL;
--> statement-breakpoint

-- 3. audit_trail append-only enforcement (PCI DSS Req 10.5).
-- No application code legitimately UPDATEs audit_trail and the only legitimate
-- DELETE is the ON DELETE CASCADE when a whole tenant is removed (seed --force /
-- tenant offboarding). The previous updated_at/$onUpdate column was dead weight —
-- drop it. Install BEFORE UPDATE/DELETE triggers that raise unless the session has
-- explicitly opted in via the `audit_trail.allow_delete` GUC. This is fail-closed
-- by default (any stray UPDATE/DELETE aborts) yet keeps deliberate, audited tenant
-- purges working: the purge path sets the GUC for the duration of its transaction.
-- The flag is session-local (set_config(..., is_local => true)) so it cannot leak
-- to other connections or persist beyond the purge transaction.
ALTER TABLE audit_trail DROP COLUMN IF EXISTS updated_at;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION audit_trail_block_mutation() RETURNS trigger AS $$
BEGIN
  -- UPDATE is never legitimate on an append-only audit record.
  IF TG_OP = 'UPDATE' THEN
    RAISE EXCEPTION 'audit_trail is append-only (PCI DSS Req 10.5): UPDATE is not permitted'
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  -- DELETE only permitted inside a transaction that has explicitly opted in
  -- (tenant cascade purge). current_setting(..., true) returns NULL when unset.
  IF TG_OP = 'DELETE' AND COALESCE(current_setting('audit_trail.allow_delete', true), 'off') <> 'on' THEN
    RAISE EXCEPTION 'audit_trail is append-only (PCI DSS Req 10.5): DELETE requires an authorised purge'
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF TG_OP = 'DELETE' THEN
    RETURN OLD;
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;
--> statement-breakpoint
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_trigger
    WHERE tgname = 'audit_trail_no_update'
      AND tgrelid = 'audit_trail'::regclass
      AND NOT tgisinternal
  ) THEN
    CREATE TRIGGER audit_trail_no_update
      BEFORE UPDATE ON audit_trail
      FOR EACH ROW EXECUTE FUNCTION audit_trail_block_mutation();
  END IF;
END $$;
--> statement-breakpoint
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_trigger
    WHERE tgname = 'audit_trail_no_delete'
      AND tgrelid = 'audit_trail'::regclass
      AND NOT tgisinternal
  ) THEN
    CREATE TRIGGER audit_trail_no_delete
      BEFORE DELETE ON audit_trail
      FOR EACH ROW EXECUTE FUNCTION audit_trail_block_mutation();
  END IF;
END $$;

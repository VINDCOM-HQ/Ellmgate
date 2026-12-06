-- Add encryption, expiry, and revocation columns to shared_session.
--
-- The application schema (src/schema/shared-session.sql.ts) was extended for
-- at-rest encryption (PCI DSS 4.0.1 Req 3.5 / CWE-312), session-share expiry
-- (NIST CSF PR.DS-01 / CWE-613), and soft revocation, but no migration was
-- generated. Read/write paths reference these columns, so without them every
-- shared_session query fails at runtime (and startup bootstrap with it).
--
-- Idempotent: safe to re-run, and safe where columns were added manually as a
-- hotfix. Mirrors the existing IF NOT EXISTS convention in this migrations dir.

ALTER TABLE "shared_session" ADD COLUMN IF NOT EXISTS "bundle_enc" text;
--> statement-breakpoint
ALTER TABLE "shared_session" ADD COLUMN IF NOT EXISTS "expires_at" timestamp with time zone;
--> statement-breakpoint
ALTER TABLE "shared_session" ADD COLUMN IF NOT EXISTS "revoked_at" timestamp with time zone;
--> statement-breakpoint
ALTER TABLE "shared_session" ALTER COLUMN "bundle" DROP NOT NULL;
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "shared_session_active_tenant_idx" ON "shared_session" ("tenant_id") WHERE "revoked_at" IS NULL;

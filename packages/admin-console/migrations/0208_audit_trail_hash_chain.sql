ALTER TABLE "audit_trail" ADD COLUMN IF NOT EXISTS "chain_seq" bigint;
--> statement-breakpoint
ALTER TABLE "audit_trail" ADD COLUMN IF NOT EXISTS "prev_hash" varchar(64);
--> statement-breakpoint
ALTER TABLE "audit_trail" ADD COLUMN IF NOT EXISTS "row_hash" varchar(64);
--> statement-breakpoint
ALTER TABLE "audit_trail" ADD COLUMN IF NOT EXISTS "signature" varchar(128);
--> statement-breakpoint
ALTER TABLE "audit_trail" ADD COLUMN IF NOT EXISTS "signed_at" varchar(32);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "audit_chain_seq_uidx"
  ON "audit_trail" ("tenant_id", "chain_seq")
  WHERE "chain_seq" IS NOT NULL;
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "audit_chain_head" (
  "tenant_id" uuid PRIMARY KEY NOT NULL REFERENCES "tenant"("id") ON DELETE CASCADE,
  "last_seq" bigint NOT NULL DEFAULT 0,
  "last_hash" varchar(64) NOT NULL,
  "genesis_hash" varchar(64) NOT NULL,
  "pruned_through_seq" bigint NOT NULL DEFAULT 0,
  "pruned_through_hash" varchar(64),
  "started_at" timestamptz NOT NULL DEFAULT now(),
  "updated_at" timestamptz NOT NULL DEFAULT now()
);
--> statement-breakpoint
CREATE OR REPLACE FUNCTION audit_chain_field(value text) RETURNS text
  LANGUAGE sql IMMUTABLE PARALLEL SAFE AS $fn$
  SELECT CASE WHEN value IS NULL THEN '-' ELSE octet_length(value)::text || ':' || value END
$fn$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION audit_chain_genesis_hash(tenant uuid) RETURNS varchar(64)
  LANGUAGE sql IMMUTABLE PARALLEL SAFE AS $fn$
  SELECT encode(sha256(convert_to('ellmgate-audit-genesis-v1:' || tenant::text, 'UTF8')), 'hex')::varchar(64)
$fn$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION audit_chain_row_hash(
  seq bigint,
  prev varchar,
  row_id uuid,
  tenant uuid,
  actor uuid,
  email varchar,
  act varchar,
  res varchar,
  res_id uuid,
  body jsonb,
  ip varchar,
  created timestamptz,
  sig varchar,
  sig_at varchar
) RETURNS varchar(64)
  LANGUAGE sql STABLE PARALLEL SAFE AS $fn$
  SELECT encode(sha256(convert_to(
    'ellmgate-audit-chain-v1' || chr(10)
    || audit_chain_field(seq::text)
    || audit_chain_field(prev)
    || audit_chain_field(row_id::text)
    || audit_chain_field(tenant::text)
    || audit_chain_field(actor::text)
    || audit_chain_field(email)
    || audit_chain_field(act)
    || audit_chain_field(res)
    || audit_chain_field(res_id::text)
    || audit_chain_field(body::text)
    || audit_chain_field(ip)
    || audit_chain_field(to_char(created AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"'))
    || audit_chain_field(sig)
    || audit_chain_field(sig_at),
    'UTF8')), 'hex')::varchar(64)
$fn$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION audit_trail_chain_link() RETURNS trigger
  LANGUAGE plpgsql AS $fn$
DECLARE
  head_seq bigint;
  head_hash varchar(64);
  genesis varchar(64);
BEGIN
  genesis := audit_chain_genesis_hash(NEW.tenant_id);
  INSERT INTO audit_chain_head ("tenant_id", "last_seq", "last_hash", "genesis_hash")
    VALUES (NEW.tenant_id, 0, genesis, genesis)
    ON CONFLICT ("tenant_id") DO NOTHING;
  SELECT "last_seq", "last_hash" INTO head_seq, head_hash
    FROM audit_chain_head WHERE "tenant_id" = NEW.tenant_id FOR UPDATE;
  IF NEW.resource = 'agent_pep' AND EXISTS (
    SELECT 1 FROM audit_trail existing
    WHERE existing.tenant_id = NEW.tenant_id
      AND existing.resource = 'agent_pep'
      AND existing.actor_id = NEW.actor_id
      AND (existing.details ->> 'deviceId') = (NEW.details ->> 'deviceId')
      AND ((existing.details ->> 'sequence')::bigint) = ((NEW.details ->> 'sequence')::bigint)
  ) THEN
    RETURN NULL;
  END IF;
  NEW.chain_seq := head_seq + 1;
  NEW.prev_hash := head_hash;
  NEW.created_at := COALESCE(NEW.created_at, now());
  NEW.row_hash := audit_chain_row_hash(
    NEW.chain_seq, NEW.prev_hash, NEW.id, NEW.tenant_id, NEW.actor_id, NEW.actor_email,
    NEW.action, NEW.resource, NEW.resource_id, NEW.details, NEW.ip_address, NEW.created_at,
    NEW.signature, NEW.signed_at
  );
  UPDATE audit_chain_head
    SET "last_seq" = NEW.chain_seq, "last_hash" = NEW.row_hash, "updated_at" = now()
    WHERE "tenant_id" = NEW.tenant_id;
  RETURN NEW;
END;
$fn$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION audit_trail_chain_prune() RETURNS trigger
  LANGUAGE plpgsql AS $fn$
BEGIN
  UPDATE audit_chain_head h
    SET "pruned_through_seq" = COALESCE(r.min_seq - 1, h.last_seq),
        "pruned_through_hash" = COALESCE(r.min_prev, h.last_hash),
        "updated_at" = now()
    FROM (SELECT DISTINCT d.tenant_id FROM audit_trail_deleted d WHERE d.chain_seq IS NOT NULL) touched
    LEFT JOIN LATERAL (
      SELECT a.chain_seq AS min_seq, a.prev_hash AS min_prev
      FROM audit_trail a
      WHERE a.tenant_id = touched.tenant_id AND a.chain_seq IS NOT NULL
      ORDER BY a.chain_seq
      LIMIT 1
    ) r ON true
    WHERE h.tenant_id = touched.tenant_id
      AND COALESCE(r.min_seq - 1, h.last_seq) > h.pruned_through_seq;
  RETURN NULL;
END;
$fn$;
--> statement-breakpoint
DO $mig$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_trigger
    WHERE tgname = 'audit_trail_chain_link' AND tgrelid = 'audit_trail'::regclass AND NOT tgisinternal
  ) THEN
    CREATE TRIGGER audit_trail_chain_link
      BEFORE INSERT ON audit_trail
      FOR EACH ROW EXECUTE FUNCTION audit_trail_chain_link();
  END IF;
END
$mig$;
--> statement-breakpoint
DO $mig$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_trigger
    WHERE tgname = 'audit_trail_chain_prune' AND tgrelid = 'audit_trail'::regclass AND NOT tgisinternal
  ) THEN
    CREATE TRIGGER audit_trail_chain_prune
      AFTER DELETE ON audit_trail
      REFERENCING OLD TABLE AS audit_trail_deleted
      FOR EACH STATEMENT EXECUTE FUNCTION audit_trail_chain_prune();
  END IF;
END
$mig$;
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "audit_agent_pep_actor_seq_uidx"
  ON "audit_trail" ("tenant_id", "actor_id", (details ->> 'deviceId'), ((details ->> 'sequence')::bigint))
  WHERE "resource" = 'agent_pep';
--> statement-breakpoint
DROP INDEX IF EXISTS "audit_agent_pep_seq_uidx";
--> statement-breakpoint
INSERT INTO "audit_trail" ("tenant_id", "actor_id", "actor_email", "action", "resource", "details", "ip_address")
SELECT
  t."id",
  '00000000-0000-0000-0000-000000000000'::uuid,
  'audit-chain',
  'audit_chain_genesis',
  'audit_trail',
  jsonb_build_object(
    'reason', 'tamper-evident hash chain started; earlier rows predate the chain and are not covered',
    'preChainRows', (SELECT count(*) FROM "audit_trail" a WHERE a."tenant_id" = t."id" AND a."chain_seq" IS NULL),
    'preChainLatestAt', (SELECT max(a."created_at") FROM "audit_trail" a WHERE a."tenant_id" = t."id" AND a."chain_seq" IS NULL)
  ),
  'system'
FROM "tenant" t
WHERE NOT EXISTS (SELECT 1 FROM "audit_chain_head" h WHERE h."tenant_id" = t."id")
  AND EXISTS (SELECT 1 FROM "audit_trail" a WHERE a."tenant_id" = t."id" AND a."chain_seq" IS NULL);

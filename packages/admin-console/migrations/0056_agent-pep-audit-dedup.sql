-- Idempotent agent-PEP audit ingest: dedup duplicate (deviceId, sequence) rows.
--
-- The agent's audit uploader (enterprise-agent/src/audit/audit-uploader.ts)
-- assigns a monotonic per-device sequence at ENQUEUE time and retries any batch
-- that was committed-but-unacked (10s request timeout / dropped connection). The
-- ingest endpoint (routes/api/v1/device/audit-events/+server.ts) previously did a bare
-- insert(rows), so a re-sent batch wrote DUPLICATE audit_trail rows for the same
-- (tenant_id, deviceId, sequence) — and migration 0055 made audit_trail
-- append-only, so those duplicates can never be cleaned up afterwards.
--
-- Fix: a PARTIAL unique index over the agent-PEP rows only, keyed on the tenant
-- plus the deviceId/sequence that live inside the `details` JSONB. The ingest
-- insert switches to ON CONFLICT DO NOTHING (see +server.ts) so a re-sent
-- identical batch is silently de-duplicated and the reported `accepted` count
-- reflects only the rows actually written.
--
-- Why partial (WHERE resource = 'agent_pep'): only agent-PEP rows carry the
-- deviceId/sequence keys in details; every other audit_trail row has those
-- expressions evaluate to NULL, and a non-partial unique index over NULLs would
-- both be meaningless and collide. Scoping to resource = 'agent_pep' keeps the
-- constraint exactly where the dedup contract applies.
--
-- Why DO NOTHING (not DO UPDATE): the 0055 BEFORE UPDATE trigger
-- (audit_trail_block_mutation) raises unconditionally, so ON CONFLICT DO UPDATE
-- would fire that trigger and abort the insert. DO NOTHING skips the conflicting
-- row WITHOUT firing the UPDATE trigger — the only append-only-safe choice.
--
-- IF NOT EXISTS keeps this safe under the auto-migrate runner's repair pass
-- (auto-migrate.ts re-runs tracked migrations to heal schema drift).
--
-- Residual (NOT done here): if this bug already fired on a target DB, duplicate
-- agent_pep rows already exist and CREATE UNIQUE INDEX will fail. Those rows
-- cannot simply be deleted because the 0055 append-only DELETE trigger blocks
-- DELETE unless the session opts in via the `audit_trail.allow_delete` GUC, so
-- de-duplicating them requires an authorised purge step run before this index.
-- On a clean DB this is a no-op.

DO $mig$
BEGIN
  IF to_regclass('public.audit_agent_pep_actor_seq_uidx') IS NULL THEN
    CREATE UNIQUE INDEX IF NOT EXISTS "audit_agent_pep_seq_uidx"
      ON "audit_trail" ("tenant_id", (details ->> 'deviceId'), ((details ->> 'sequence')::bigint))
      WHERE "resource" = 'agent_pep';
  END IF;
END
$mig$;

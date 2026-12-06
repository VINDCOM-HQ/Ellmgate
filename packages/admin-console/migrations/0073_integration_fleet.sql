ALTER TABLE "integration_access_key"
  ADD COLUMN IF NOT EXISTS "agent_registration_id" uuid REFERENCES "agent_registration"("id") ON DELETE SET NULL;

CREATE INDEX IF NOT EXISTS "integration_access_key_agent_reg_idx"
  ON "integration_access_key" ("agent_registration_id");

INSERT INTO "agent_registration" (
  "tenant_id",
  "user_id",
  "hostname",
  "agent_version",
  "agent_type",
  "session_count",
  "uptime_seconds",
  "last_heartbeat_at"
)
SELECT
  k."tenant_id",
  k."acting_user_id",
  LEFT(k."label", 255),
  'gateway',
  'integration',
  0,
  0,
  k."updated_at"
FROM "integration_access_key" k
WHERE k."revoked" = false
  AND k."agent_registration_id" IS NULL;

UPDATE "integration_access_key" k
SET "agent_registration_id" = ar."id"
FROM "agent_registration" ar
WHERE k."revoked" = false
  AND k."agent_registration_id" IS NULL
  AND ar."tenant_id" = k."tenant_id"
  AND ar."user_id" = k."acting_user_id"
  AND ar."hostname" = LEFT(k."label", 255)
  AND ar."agent_type" = 'integration';

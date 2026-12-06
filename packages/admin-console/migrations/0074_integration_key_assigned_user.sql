ALTER TABLE "integration_access_key"
  ADD COLUMN IF NOT EXISTS "assigned_user_id" uuid REFERENCES "user"("id") ON DELETE RESTRICT;

CREATE INDEX IF NOT EXISTS "integration_access_key_assigned_user_idx"
  ON "integration_access_key" ("assigned_user_id");

UPDATE "integration_access_key"
SET "assigned_user_id" = "acting_user_id"
WHERE "assigned_user_id" IS NULL
  AND EXISTS (
    SELECT 1 FROM "user" u
    WHERE u."id" = "integration_access_key"."acting_user_id"
      AND u."idp_user_id" NOT LIKE 'integration:%'
  );

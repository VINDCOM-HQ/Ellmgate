DO $mig$
BEGIN
  PERFORM set_config('row_security', 'off', true);
  LOCK TABLE "integration_access_key", "integration_key_policy", "integration_key_approval" IN ACCESS EXCLUSIVE MODE;

  IF EXISTS (SELECT 1 FROM "integration_access_key" WHERE "approval_id" IS NOT NULL) THEN
    RAISE EXCEPTION 'Cannot roll back while integration access keys belong to approvals';
  END IF;
  IF EXISTS (SELECT 1 FROM "integration_key_policy") OR EXISTS (SELECT 1 FROM "integration_key_approval") THEN
    RAISE EXCEPTION 'Cannot roll back while integration key policies or approvals exist';
  END IF;

  ALTER TABLE "integration_access_key" DROP COLUMN "approval_id";
  DROP TABLE "integration_key_approval";
  DROP TABLE "integration_key_policy";
  DROP FUNCTION "integration_key_reject_reenable"();
  DROP FUNCTION "integration_key_reject_approval_binding_change"();
  DELETE FROM "__migrations" WHERE "name" = '0304_integration_key_approvals';
END
$mig$;

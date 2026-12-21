DO $mig$
BEGIN
  PERFORM set_config('row_security', 'off', true);
  LOCK TABLE "integration_access_key", "integration_service_account" IN ACCESS EXCLUSIVE MODE;

  IF EXISTS (SELECT 1 FROM "integration_access_key" WHERE "service_account_id" IS NOT NULL) THEN
    RAISE EXCEPTION 'Cannot roll back while integration access keys belong to service accounts';
  END IF;
  IF EXISTS (SELECT 1 FROM "integration_service_account") THEN
    RAISE EXCEPTION 'Cannot roll back while integration service accounts exist';
  END IF;

  ALTER TABLE "integration_access_key" DROP COLUMN "service_account_id";
  DROP TABLE "integration_service_account";
  DELETE FROM "__migrations" WHERE "name" = '0303_integration_service_accounts';
END
$mig$;

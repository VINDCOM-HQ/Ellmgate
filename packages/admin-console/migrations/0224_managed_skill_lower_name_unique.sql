DO $mig$
DECLARE
  duplicate_groups integer;
BEGIN
  SELECT count(*) INTO duplicate_groups FROM (
    SELECT 1 FROM "managed_skill"
    GROUP BY "tenant_id", lower("name")
    HAVING count(*) > 1
  ) AS duplicates;
  IF duplicate_groups > 0 THEN
    RAISE WARNING 'managed_skill has % skill name group(s) that differ only by case; rename them, then create managed_skill_tenant_lower_name_uniq', duplicate_groups;
  ELSE
    CREATE UNIQUE INDEX IF NOT EXISTS "managed_skill_tenant_lower_name_uniq" ON "managed_skill" ("tenant_id", lower("name"));
  END IF;
END
$mig$;

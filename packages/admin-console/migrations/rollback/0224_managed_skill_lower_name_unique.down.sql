DROP INDEX IF EXISTS "managed_skill_tenant_lower_name_uniq";
DELETE FROM __migrations WHERE name = '0224_managed_skill_lower_name_unique';

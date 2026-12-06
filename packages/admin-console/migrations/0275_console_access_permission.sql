UPDATE "role"
SET "permissions" = "permissions" || '{"console_access": true}'::jsonb
WHERE "name" = 'Admin' AND "is_system" = true;

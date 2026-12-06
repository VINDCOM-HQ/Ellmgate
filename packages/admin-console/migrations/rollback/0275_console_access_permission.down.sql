UPDATE "role"
SET "permissions" = "permissions" - 'console_access'
WHERE "name" = 'Admin' AND "is_system" = true;
--> statement-breakpoint

DELETE FROM "__migrations" WHERE "name" = '0275_console_access_permission';

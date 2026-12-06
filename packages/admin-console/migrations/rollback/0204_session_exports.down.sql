DROP TABLE IF EXISTS "session_export_grant";
--> statement-breakpoint
DROP TABLE IF EXISTS "session_export_policy";
--> statement-breakpoint
DROP TABLE IF EXISTS "session_export";
--> statement-breakpoint
DELETE FROM "__migrations" WHERE "name" = '0204_session_exports';

DROP TRIGGER IF EXISTS "user_record_credential_event" ON "user";
--> statement-breakpoint
DROP FUNCTION IF EXISTS "ellmgate_record_user_credential_event"();
--> statement-breakpoint
DROP TABLE IF EXISTS "user_credential_event";
--> statement-breakpoint
DELETE FROM "__migrations" WHERE "name" = '0235_user_credential_event';

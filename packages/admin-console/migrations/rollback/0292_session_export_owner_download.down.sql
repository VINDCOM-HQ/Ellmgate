ALTER TABLE "session_export_policy" DROP COLUMN IF EXISTS "owner_can_download";
--> statement-breakpoint

DELETE FROM "__migrations" WHERE "name" = '0292_session_export_owner_download';

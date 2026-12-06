ALTER TABLE "security_config" ADD COLUMN IF NOT EXISTS "auto_approve_permissions" jsonb DEFAULT '[]'::jsonb NOT NULL;
--> statement-breakpoint

DELETE FROM "__migrations" WHERE "name" = '0245_drop_security_auto_approve_permissions';

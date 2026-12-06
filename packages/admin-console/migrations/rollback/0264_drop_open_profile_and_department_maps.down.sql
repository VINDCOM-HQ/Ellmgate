ALTER TABLE "user_behaviour_profile" ADD COLUMN IF NOT EXISTS "working_patterns" jsonb NOT NULL DEFAULT '{}';
--> statement-breakpoint

ALTER TABLE "department" ADD COLUMN IF NOT EXISTS "metadata" jsonb NOT NULL DEFAULT '{}'::jsonb;
--> statement-breakpoint

DELETE FROM "__migrations" WHERE "name" = '0264_drop_open_profile_and_department_maps';

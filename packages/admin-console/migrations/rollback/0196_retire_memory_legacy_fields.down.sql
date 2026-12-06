ALTER TABLE "memory_config"
  ADD COLUMN IF NOT EXISTS "instruction_file_policy" text NOT NULL DEFAULT 'allow',
  ADD COLUMN IF NOT EXISTS "session_memory_enabled" boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS "session_memory_save_path" text,
  ADD COLUMN IF NOT EXISTS "max_session_memory_files" integer,
  ADD COLUMN IF NOT EXISTS "project_memory_enabled" boolean NOT NULL DEFAULT true,
  ADD COLUMN IF NOT EXISTS "user_memory_enabled" boolean NOT NULL DEFAULT true,
  ADD COLUMN IF NOT EXISTS "custom_system_prompt" text,
  ADD COLUMN IF NOT EXISTS "pre_compact_hook" text,
  ADD COLUMN IF NOT EXISTS "session_end_hook" text,
  ADD COLUMN IF NOT EXISTS "session_start_hook" text;
--> statement-breakpoint

DELETE FROM "__migrations" WHERE "name" = '0196_retire_memory_legacy_fields';

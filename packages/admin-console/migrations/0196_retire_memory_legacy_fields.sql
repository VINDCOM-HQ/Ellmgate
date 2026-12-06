ALTER TABLE "memory_config"
  DROP COLUMN IF EXISTS "custom_system_prompt",
  DROP COLUMN IF EXISTS "pre_compact_hook",
  DROP COLUMN IF EXISTS "session_end_hook",
  DROP COLUMN IF EXISTS "session_start_hook",
  DROP COLUMN IF EXISTS "session_memory_enabled",
  DROP COLUMN IF EXISTS "session_memory_save_path",
  DROP COLUMN IF EXISTS "max_session_memory_files",
  DROP COLUMN IF EXISTS "project_memory_enabled",
  DROP COLUMN IF EXISTS "user_memory_enabled",
  DROP COLUMN IF EXISTS "instruction_file_policy";

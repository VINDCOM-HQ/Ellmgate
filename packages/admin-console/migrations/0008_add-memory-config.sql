CREATE TABLE IF NOT EXISTS "memory_config" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "tenant_id" uuid NOT NULL UNIQUE REFERENCES "tenant"("id") ON DELETE CASCADE,
  "auto_compaction" boolean NOT NULL DEFAULT true,
  "output_pruning" boolean NOT NULL DEFAULT true,
  "claude_md_policy" text NOT NULL DEFAULT 'allow',
  "session_memory_enabled" boolean NOT NULL DEFAULT false,
  "session_memory_save_path" text,
  "max_session_memory_files" integer,
  "project_memory_enabled" boolean NOT NULL DEFAULT true,
  "user_memory_enabled" boolean NOT NULL DEFAULT true,
  "custom_system_prompt" text,
  "pre_compact_hook" text,
  "session_end_hook" text,
  "session_start_hook" text,
  "created_at" timestamp with time zone NOT NULL DEFAULT now(),
  "updated_at" timestamp with time zone NOT NULL DEFAULT now()
);

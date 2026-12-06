-- Rename claude_md_policy → instruction_file_policy (LLM-agnostic naming)
ALTER TABLE "memory_config" RENAME COLUMN "claude_md_policy" TO "instruction_file_policy";

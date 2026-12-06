ALTER TABLE "security_config" DROP COLUMN IF EXISTS "redact_tool_output_secrets";
--> statement-breakpoint

DELETE FROM "__migrations" WHERE "name" = '0189_redact_tool_output_secrets';

DROP INDEX IF EXISTS "trace_span_tenant_request_idx";
--> statement-breakpoint
DROP TABLE IF EXISTS "audit_auth_failure_window";
--> statement-breakpoint
DROP TABLE IF EXISTS "observability_retention";
--> statement-breakpoint
ALTER TABLE IF EXISTS "security_config" DROP COLUMN IF EXISTS "store_trace_spans";
--> statement-breakpoint
DELETE FROM "__migrations" WHERE "name" = '0207_observability_pipelines';

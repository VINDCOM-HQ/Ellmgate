DROP INDEX IF EXISTS "trace_span_tenant_request_idx";
--> statement-breakpoint

UPDATE "trace_span"
SET "attributes" = (
  SELECT COALESCE(
    jsonb_object_agg(
      CASE "key"
        WHEN 'request_id' THEN 'requestId'
        WHEN 'model_id' THEN 'modelId'
        WHEN 'provider_id' THEN 'providerId'
        WHEN 'prompt_tokens' THEN 'promptTokens'
        WHEN 'completion_tokens' THEN 'completionTokens'
        WHEN 'measurement_source' THEN 'measurementSource'
        WHEN 'attachment_count' THEN 'attachmentCount'
        ELSE "key"
      END,
      "value"
    ),
    '{}'::jsonb
  )
  FROM jsonb_each("trace_span"."attributes")
)
WHERE "attributes" ?| ARRAY[
  'request_id', 'model_id', 'provider_id', 'prompt_tokens',
  'completion_tokens', 'measurement_source', 'attachment_count'
];
--> statement-breakpoint

CREATE INDEX IF NOT EXISTS "trace_span_tenant_request_idx"
  ON "trace_span" ("tenant_id", (("attributes" ->> 'requestId')));

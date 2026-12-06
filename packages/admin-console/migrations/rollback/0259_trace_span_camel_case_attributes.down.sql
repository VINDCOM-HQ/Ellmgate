DROP INDEX IF EXISTS "trace_span_tenant_request_idx";
--> statement-breakpoint

UPDATE "trace_span"
SET "attributes" = (
  SELECT COALESCE(
    jsonb_object_agg(
      CASE "key"
        WHEN 'requestId' THEN 'request_id'
        WHEN 'modelId' THEN 'model_id'
        WHEN 'providerId' THEN 'provider_id'
        WHEN 'promptTokens' THEN 'prompt_tokens'
        WHEN 'completionTokens' THEN 'completion_tokens'
        WHEN 'measurementSource' THEN 'measurement_source'
        WHEN 'attachmentCount' THEN 'attachment_count'
        ELSE "key"
      END,
      "value"
    ),
    '{}'::jsonb
  )
  FROM jsonb_each("trace_span"."attributes")
)
WHERE "attributes" ?| ARRAY[
  'requestId', 'modelId', 'providerId', 'promptTokens',
  'completionTokens', 'measurementSource', 'attachmentCount'
];
--> statement-breakpoint

CREATE INDEX IF NOT EXISTS "trace_span_tenant_request_idx"
  ON "trace_span" ("tenant_id", (("attributes" ->> 'request_id')));

--> statement-breakpoint

DELETE FROM "__migrations" WHERE "name" = '0259_trace_span_camel_case_attributes';

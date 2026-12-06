ALTER TABLE "llm_config" ADD COLUMN IF NOT EXISTS "model_type" varchar(32) NOT NULL DEFAULT 'llm';

UPDATE "llm_config"
SET "model_type" = 'embedding'
WHERE lower("model_id") LIKE '%embed%'
   OR lower("model_id") LIKE '%nomic-embed%'
   OR lower("model_id") LIKE '%arctic-embed%'
   OR lower("model_id") LIKE '%mxbai-embed%';

UPDATE "llm_config"
SET "model_type" = 'reranker'
WHERE lower("model_id") LIKE '%rerank%';

CREATE INDEX IF NOT EXISTS "llm_config_model_type_idx" ON "llm_config" ("tenant_id", "model_type");

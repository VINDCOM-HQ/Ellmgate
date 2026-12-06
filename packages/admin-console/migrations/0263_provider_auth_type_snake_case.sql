UPDATE "llm_config"
SET "provider_config" = jsonb_set("provider_config", '{authType}', to_jsonb('api_key'::text))
WHERE jsonb_typeof("provider_config") = 'object' AND "provider_config" ->> 'authType' = 'api-key';

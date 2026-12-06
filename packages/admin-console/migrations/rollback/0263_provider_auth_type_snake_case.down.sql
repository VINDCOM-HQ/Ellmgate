UPDATE "llm_config"
SET "provider_config" = jsonb_set("provider_config", '{authType}', to_jsonb('api-key'::text))
WHERE jsonb_typeof("provider_config") = 'object' AND "provider_config" ->> 'authType' = 'api_key';

--> statement-breakpoint

DELETE FROM "__migrations" WHERE "name" = '0263_provider_auth_type_snake_case';

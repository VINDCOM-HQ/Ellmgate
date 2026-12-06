ALTER TABLE "identity_provider" DROP COLUMN IF EXISTS "webui_client_id";
DELETE FROM __migrations WHERE name = '0225_identity_provider_webui_client_id';

ALTER TABLE "identity_provider" DROP COLUMN IF EXISTS "webui_client_secret_enc";
DELETE FROM "__migrations" WHERE "name" = '0253_identity_provider_webui_client_secret';

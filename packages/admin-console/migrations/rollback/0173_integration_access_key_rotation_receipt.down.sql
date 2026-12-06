ALTER TABLE "integration_access_key" DROP CONSTRAINT IF EXISTS "integration_access_key_rotation_receipt_pair_check";
ALTER TABLE "integration_access_key" DROP COLUMN IF EXISTS "rotation_receipt_request_id", DROP COLUMN IF EXISTS "rotation_receipt_token_enc", DROP COLUMN IF EXISTS "rotation_receipt_expires_at";

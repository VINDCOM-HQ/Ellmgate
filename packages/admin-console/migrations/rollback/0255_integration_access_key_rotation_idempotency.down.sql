ALTER TABLE "integration_access_key" DROP COLUMN IF EXISTS "rotation_receipt_overlap_seconds";
--> statement-breakpoint

ALTER TABLE "integration_access_key" DROP COLUMN IF EXISTS "rotation_receipt_idempotency_key";
--> statement-breakpoint

ALTER TABLE "integration_access_key" ADD COLUMN IF NOT EXISTS "rotation_receipt_request_id" uuid;
--> statement-breakpoint

UPDATE "integration_access_key"
SET "rotation_receipt_token_enc" = NULL, "rotation_receipt_expires_at" = NULL
WHERE "rotation_receipt_token_enc" IS NOT NULL;
--> statement-breakpoint

DELETE FROM "__migrations" WHERE "name" = '0255_integration_access_key_rotation_idempotency';

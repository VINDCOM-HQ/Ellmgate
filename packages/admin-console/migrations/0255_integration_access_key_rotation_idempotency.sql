ALTER TABLE "integration_access_key" DROP COLUMN IF EXISTS "rotation_receipt_request_id";
--> statement-breakpoint

ALTER TABLE "integration_access_key" ADD COLUMN IF NOT EXISTS "rotation_receipt_idempotency_key" varchar(128);
--> statement-breakpoint

ALTER TABLE "integration_access_key" ADD COLUMN IF NOT EXISTS "rotation_receipt_overlap_seconds" integer;
--> statement-breakpoint

UPDATE "integration_access_key"
SET "rotation_receipt_token_enc" = NULL, "rotation_receipt_expires_at" = NULL
WHERE "rotation_receipt_token_enc" IS NOT NULL;

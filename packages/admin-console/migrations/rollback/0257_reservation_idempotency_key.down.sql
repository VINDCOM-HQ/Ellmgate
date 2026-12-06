DELETE FROM "gateway_budget_reservation"
WHERE "idempotency_key" !~ '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$';
--> statement-breakpoint

ALTER INDEX IF EXISTS "gateway_budget_reservation_idempotency_uniq" RENAME TO "gateway_budget_reservation_request_uniq";
--> statement-breakpoint

ALTER TABLE "gateway_budget_reservation" ALTER COLUMN "idempotency_key" TYPE uuid USING "idempotency_key"::uuid;
--> statement-breakpoint

ALTER TABLE "gateway_budget_reservation" RENAME COLUMN "idempotency_key" TO "request_id";
--> statement-breakpoint

DELETE FROM "token_limit_reservation"
WHERE "idempotency_key" !~ '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$';
--> statement-breakpoint

ALTER INDEX IF EXISTS "token_limit_reservation_idempotency_uniq" RENAME TO "token_limit_reservation_request_uniq";
--> statement-breakpoint

ALTER TABLE "token_limit_reservation" ALTER COLUMN "idempotency_key" TYPE uuid USING "idempotency_key"::uuid;
--> statement-breakpoint

ALTER TABLE "token_limit_reservation" RENAME COLUMN "idempotency_key" TO "request_id";
--> statement-breakpoint

DELETE FROM "__migrations" WHERE "name" = '0257_reservation_idempotency_key';

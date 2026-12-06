ALTER TABLE "token_limit_reservation" RENAME COLUMN "request_id" TO "idempotency_key";
--> statement-breakpoint

ALTER TABLE "token_limit_reservation" ALTER COLUMN "idempotency_key" TYPE varchar(128) USING "idempotency_key"::text;
--> statement-breakpoint

ALTER INDEX IF EXISTS "token_limit_reservation_request_uniq" RENAME TO "token_limit_reservation_idempotency_uniq";
--> statement-breakpoint

ALTER TABLE "gateway_budget_reservation" RENAME COLUMN "request_id" TO "idempotency_key";
--> statement-breakpoint

ALTER TABLE "gateway_budget_reservation" ALTER COLUMN "idempotency_key" TYPE varchar(128) USING "idempotency_key"::text;
--> statement-breakpoint

ALTER INDEX IF EXISTS "gateway_budget_reservation_request_uniq" RENAME TO "gateway_budget_reservation_idempotency_uniq";

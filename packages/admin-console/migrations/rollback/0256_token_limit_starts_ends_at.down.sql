ALTER TABLE "token_limit" RENAME COLUMN "ends_at" TO "end_date";
--> statement-breakpoint

ALTER TABLE "token_limit" RENAME COLUMN "starts_at" TO "start_date";
--> statement-breakpoint

DELETE FROM "__migrations" WHERE "name" = '0256_token_limit_starts_ends_at';

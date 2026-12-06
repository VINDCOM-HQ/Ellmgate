ALTER TABLE "token_limit" RENAME COLUMN "start_date" TO "starts_at";
--> statement-breakpoint

ALTER TABLE "token_limit" RENAME COLUMN "end_date" TO "ends_at";

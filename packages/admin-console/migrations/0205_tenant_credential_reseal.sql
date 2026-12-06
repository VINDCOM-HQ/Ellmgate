CREATE TABLE IF NOT EXISTS "app_data_migration" (
  "name" varchar(128) PRIMARY KEY NOT NULL,
  "completed_at" timestamp with time zone NOT NULL DEFAULT now(),
  "details" jsonb NOT NULL DEFAULT '{}'::jsonb
);

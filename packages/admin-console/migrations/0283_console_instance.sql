CREATE TABLE IF NOT EXISTS "console_instance" (
  "instance_id" varchar(64) PRIMARY KEY NOT NULL,
  "schema_version" integer NOT NULL,
  "started_at" timestamptz NOT NULL DEFAULT now(),
  "last_seen_at" timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT "console_instance_values_check" CHECK (
    "instance_id" ~ '^console-[0-9a-f-]{36}$'
    AND "schema_version" BETWEEN 1 AND 999999
    AND "last_seen_at" >= "started_at"
  )
);
--> statement-breakpoint

CREATE INDEX IF NOT EXISTS "console_instance_last_seen_idx" ON "console_instance" ("last_seen_at");

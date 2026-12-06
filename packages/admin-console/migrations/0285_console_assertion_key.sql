CREATE TABLE IF NOT EXISTS "console_assertion_key" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "tenant_id" uuid NOT NULL REFERENCES "tenant"("id") ON DELETE CASCADE,
  "kid" varchar(64) NOT NULL,
  "public_jwk" jsonb NOT NULL,
  "private_key_enc" text NOT NULL,
  "status" varchar(16) NOT NULL,
  "created_at" timestamptz NOT NULL DEFAULT now(),
  "activated_at" timestamptz,
  "retired_at" timestamptz,
  CONSTRAINT "console_assertion_key_values_check" CHECK (
    "status" IN ('active', 'next', 'retired')
    AND "kid" ~ '^ca1-[A-Za-z0-9_-]{43}$'
    AND jsonb_typeof("public_jwk") = 'object'
    AND (("status" = 'active') <= ("activated_at" IS NOT NULL))
    AND (("status" = 'retired') = ("retired_at" IS NOT NULL))
  )
);
--> statement-breakpoint

CREATE UNIQUE INDEX IF NOT EXISTS "console_assertion_key_kid_idx" ON "console_assertion_key" ("kid");
--> statement-breakpoint

CREATE UNIQUE INDEX IF NOT EXISTS "console_assertion_key_one_active_idx"
  ON "console_assertion_key" ("tenant_id")
  WHERE "status" = 'active';
--> statement-breakpoint

CREATE UNIQUE INDEX IF NOT EXISTS "console_assertion_key_one_next_idx"
  ON "console_assertion_key" ("tenant_id")
  WHERE "status" = 'next';
--> statement-breakpoint

CREATE INDEX IF NOT EXISTS "console_assertion_key_tenant_created_idx"
  ON "console_assertion_key" ("tenant_id", "created_at");

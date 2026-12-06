CREATE TABLE IF NOT EXISTS "language_policy" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "tenant_id" uuid NOT NULL REFERENCES "tenant"("id") ON DELETE CASCADE,
  "language" varchar(35) NOT NULL DEFAULT 'en-US',
  "spelling" varchar(8),
  "formality" varchar(16) NOT NULL DEFAULT 'neutral',
  "forbidden_characters" jsonb NOT NULL DEFAULT '[]'::jsonb,
  "forbidden_phrases" jsonb NOT NULL DEFAULT '[]'::jsonb,
  "style_guide" text NOT NULL DEFAULT '',
  "enabled" boolean NOT NULL DEFAULT false,
  "created_at" timestamptz NOT NULL DEFAULT now(),
  "updated_at" timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT "language_policy_tenant_uniq" UNIQUE ("tenant_id")
);
--> statement-breakpoint

DO $mig$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'language_policy_values_check') THEN
    ALTER TABLE "language_policy" ADD CONSTRAINT "language_policy_values_check"
      CHECK (
        char_length("language") BETWEEN 2 AND 35
        AND ("spelling" IS NULL OR "spelling" IN ('us', 'uk', 'au', 'ca'))
        AND "formality" IN ('formal', 'neutral', 'casual')
        AND char_length("style_guide") <= 4000
      );
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'language_policy_lists_check') THEN
    ALTER TABLE "language_policy" ADD CONSTRAINT "language_policy_lists_check"
      CHECK (
        jsonb_typeof("forbidden_characters") = 'array'
        AND jsonb_typeof("forbidden_phrases") = 'array'
        AND jsonb_array_length("forbidden_characters") <= 100
        AND jsonb_array_length("forbidden_phrases") <= 100
      );
  END IF;
END
$mig$;
--> statement-breakpoint

ALTER TABLE "language_policy" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "language_policy" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint

DO $mig$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_policies WHERE tablename = 'language_policy' AND policyname = 'language_policy_tenant_isolation'
  ) THEN
    CREATE POLICY "language_policy_tenant_isolation" ON "language_policy"
      FOR ALL
      USING ("ellmgate_tenant_rls_check"("tenant_id"))
      WITH CHECK ("ellmgate_tenant_rls_check"("tenant_id"));
  END IF;
END
$mig$;

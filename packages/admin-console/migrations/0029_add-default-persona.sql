ALTER TABLE "tenant" ADD COLUMN IF NOT EXISTS "default_persona_name" VARCHAR(128);
UPDATE "tenant" SET "default_persona_name" = 'build' WHERE "default_persona_name" IS NULL;

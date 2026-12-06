-- Allow non-UUID IdP subjects (Google/Auth0/Okta `sub`, etc.) in entra_object_id.
-- Previously uuid-only; opaque subs caused silent insert failures in hooks.server.ts.
ALTER TABLE "user" ALTER COLUMN "entra_object_id" SET DATA TYPE text USING "entra_object_id"::text;

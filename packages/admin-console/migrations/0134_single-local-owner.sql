CREATE UNIQUE INDEX IF NOT EXISTS "user_single_local_owner_idx" ON "user" ("auth_source") WHERE "auth_source" = 'local';

-- Local-auth setup (LocalAdmin.createOwner) has a check-then-insert race on
-- "does an owner already exist": two concurrent /setup requests using
-- DIFFERENT emails aren't caught by the existing per-email unique indexes
-- (user_tenant_entra_idx / user_tenant_idp_user_idx), since those key on the
-- email-derived id and two different emails never collide there. This index
-- is the actual guarantee: at most one local owner per tenant, enforced
-- atomically at the database rather than by an application-level check.
CREATE UNIQUE INDEX IF NOT EXISTS "user_tenant_single_local_owner_idx"
  ON "user" ("tenant_id")
  WHERE "auth_source" = 'local' AND "is_owner" = true;

-- Force row-level security on every tenant/user-scoped table.
--
-- `ENABLE ROW LEVEL SECURITY` alone does NOT apply to the table OWNER role.
-- The gateway connects as the role that owns these tables (it runs the
-- migrations), so with ENABLE-only RLS the owner silently bypasses every
-- policy and per-tenant / per-user isolation is NOT enforced — a cross-tenant
-- data leak. `FORCE ROW LEVEL SECURITY` makes the policies apply to the owner
-- too. This complements the runtime guards in db.rs:
--   * assert_rls_enforceable  — rejects superuser / BYPASSRLS roles
--   * assert_rls_forced        — rejects any RLS table left un-FORCEd
--
-- Every table below has policies keyed on gw_tenant() / gw_user(); the gateway
-- only ever queries them inside a ScopedDb transaction that SET LOCALs
-- app.tenant_id / app.user_id, so FORCE changes nothing for correct access and
-- closes the hole for everything else.

ALTER TABLE chat_sessions            FORCE ROW LEVEL SECURITY;
ALTER TABLE chat_messages            FORCE ROW LEVEL SECURITY;
ALTER TABLE user_credentials         FORCE ROW LEVEL SECURITY;
ALTER TABLE chat_folders             FORCE ROW LEVEL SECURITY;
ALTER TABLE chat_shares              FORCE ROW LEVEL SECURITY;
ALTER TABLE chat_message_attachments FORCE ROW LEVEL SECURITY;
ALTER TABLE user_device_keys         FORCE ROW LEVEL SECURITY;

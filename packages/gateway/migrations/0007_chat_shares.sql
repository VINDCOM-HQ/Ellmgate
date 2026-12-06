-- Org-scoped share links.
--
-- A share lets OTHER AUTHENTICATED USERS IN THE SAME TENANT read a chat
-- read-only. Never anonymous / public-internet. The share id is the capability
-- token (server-generated, 122-bit unguessable v4 UUID).
--
-- Security spine: the SELECT policy is TENANT-scoped (any same-tenant user may
-- resolve a share to discover its session + owner), but INSERT/DELETE are
-- OWNER-scoped (only the owner may create/revoke). The shared read then
-- impersonates `owner_user_id` to decrypt — so a forged share row can only ever
-- let an attacker read as themselves (their own gw_user), never escalate.

CREATE TABLE chat_shares (
    id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    session_id    uuid NOT NULL UNIQUE REFERENCES chat_sessions(id) ON DELETE CASCADE,
    tenant_id     uuid NOT NULL,
    owner_user_id uuid NOT NULL,
    created_at    timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX chat_shares_tenant_idx ON chat_shares (tenant_id);

ALTER TABLE chat_shares ENABLE ROW LEVEL SECURITY;
ALTER TABLE chat_shares FORCE  ROW LEVEL SECURITY;

-- Tenant-scoped read: any same-tenant user can resolve a share token.
CREATE POLICY chat_shares_select ON chat_shares FOR SELECT
    USING (tenant_id = (SELECT gw_tenant()));
-- Owner-scoped writes: only the owner creates/revokes their shares.
CREATE POLICY chat_shares_insert ON chat_shares FOR INSERT
    WITH CHECK (tenant_id = (SELECT gw_tenant()) AND owner_user_id = (SELECT gw_user()));
CREATE POLICY chat_shares_delete ON chat_shares FOR DELETE
    USING (tenant_id = (SELECT gw_tenant()) AND owner_user_id = (SELECT gw_user()));
-- No UPDATE policy: shares are immutable (create/delete only); the token never rotates.

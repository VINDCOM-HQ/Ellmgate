-- 0004_message_attachments.sql
--
-- Encrypted, RLS-scoped storage for chat message file attachments so chat
-- history retains the files a user shared (Teams-style "pick up where you left
-- off"). Without this, attachments are sent to the model in-flight and lost.
--
-- Security model (matches chat_messages):
--   * data_ct / filename_ct are sealed per-user with AES-256-GCM under the
--     aad slot `ibgw/attachment/v1` (see crypto.rs). The root KEK never lives
--     in the DB, so a DB compromise yields ciphertext only.
--   * `mime` and `size_bytes` are operational metadata kept in clear: mime is a
--     generic classifier needed for the serving Content-Type header (never a
--     PII vector), size drives quota/UX. The filename CAN carry PII, so it is
--     encrypted.
--   * FORCE row-level security scopes every row to its owning (tenant, user);
--     a non-superuser prod role cannot read across tenants/users.
--   * Rows are immutable (no UPDATE policy) and cascade-delete with their parent
--     message, which itself cascades from the session — so deleting a chat or
--     account crypto-shreds (KEK rotation) and hard-deletes the bytes.
--
-- The table is created empty, so the FK has no rows to revalidate and needs no
-- RLS dance (unlike the 0003 backfill).

CREATE TABLE chat_message_attachments (
    id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    message_id      uuid NOT NULL REFERENCES chat_messages(id) ON DELETE CASCADE,
    tenant_id       uuid NOT NULL,
    user_id         uuid NOT NULL,
    filename_ct     bytea NOT NULL,
    filename_nonce  bytea NOT NULL CHECK (octet_length(filename_nonce) = 12),
    mime            text  NOT NULL,
    size_bytes      bigint NOT NULL CHECK (size_bytes >= 0),
    data_ct         bytea NOT NULL,
    data_nonce      bytea NOT NULL CHECK (octet_length(data_nonce) = 12),
    created_at      timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX chat_message_attachments_message_idx
    ON chat_message_attachments (tenant_id, message_id, created_at);

ALTER TABLE chat_message_attachments ENABLE ROW LEVEL SECURITY;
ALTER TABLE chat_message_attachments FORCE  ROW LEVEL SECURITY;

CREATE POLICY chat_message_attachments_select ON chat_message_attachments FOR SELECT
    USING (tenant_id = (SELECT gw_tenant()) AND user_id = (SELECT gw_user()));
CREATE POLICY chat_message_attachments_insert ON chat_message_attachments FOR INSERT
    WITH CHECK (tenant_id = (SELECT gw_tenant()) AND user_id = (SELECT gw_user()));
CREATE POLICY chat_message_attachments_delete ON chat_message_attachments FOR DELETE
    USING (tenant_id = (SELECT gw_tenant()) AND user_id = (SELECT gw_user()));

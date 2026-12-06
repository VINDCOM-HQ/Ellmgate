-- Chat folders: group sessions under named folders.
--
-- Folder names are user content, so they get the same per-user AEAD as session
-- titles (sealed name_ct/name_nonce). RLS confines every folder to its owner,
-- mirroring chat_sessions.

CREATE TABLE chat_folders (
    id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id   uuid NOT NULL,
    user_id     uuid NOT NULL,
    name_ct     bytea NOT NULL,
    name_nonce  bytea NOT NULL CHECK (octet_length(name_nonce) = 12),
    created_at  timestamptz NOT NULL DEFAULT now(),
    updated_at  timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX chat_folders_user_idx ON chat_folders (tenant_id, user_id, created_at);

ALTER TABLE chat_folders ENABLE ROW LEVEL SECURITY;
ALTER TABLE chat_folders FORCE  ROW LEVEL SECURITY;

CREATE POLICY chat_folders_select ON chat_folders FOR SELECT
    USING (tenant_id = (SELECT gw_tenant()) AND user_id = (SELECT gw_user()));
CREATE POLICY chat_folders_insert ON chat_folders FOR INSERT
    WITH CHECK (tenant_id = (SELECT gw_tenant()) AND user_id = (SELECT gw_user()));
CREATE POLICY chat_folders_update ON chat_folders FOR UPDATE
    USING      (tenant_id = (SELECT gw_tenant()) AND user_id = (SELECT gw_user()))
    WITH CHECK (tenant_id = (SELECT gw_tenant()) AND user_id = (SELECT gw_user()));
CREATE POLICY chat_folders_delete ON chat_folders FOR DELETE
    USING (tenant_id = (SELECT gw_tenant()) AND user_id = (SELECT gw_user()));

-- Filing a session under a folder. Deleting a folder un-files its chats
-- (SET NULL) rather than deleting them.
ALTER TABLE chat_sessions
    ADD COLUMN folder_id uuid REFERENCES chat_folders(id) ON DELETE SET NULL;

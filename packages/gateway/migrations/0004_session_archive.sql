-- Session archiving.
--
-- `archived_at` NULL = active (shown in the main list); a timestamp = archived
-- (hidden from the main list, shown in the Archived view). A timestamp rather
-- than a boolean so the Archived view can sort by when it was archived.
ALTER TABLE chat_sessions
    ADD COLUMN archived_at timestamptz;

-- The sidebar lists active chats most-recent-first; this index serves that
-- filtered+ordered scan as the session count grows.
CREATE INDEX chat_sessions_user_archived_idx
    ON chat_sessions (tenant_id, user_id, archived_at, updated_at DESC);

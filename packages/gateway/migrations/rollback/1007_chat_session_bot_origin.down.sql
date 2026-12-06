DROP POLICY IF EXISTS chat_folders_bot_scope ON chat_folders;
DROP POLICY IF EXISTS chat_shares_bot_scope ON chat_shares;
DROP POLICY IF EXISTS chat_message_tool_events_bot_scope ON chat_message_tool_events;
DROP POLICY IF EXISTS chat_message_attachments_bot_scope ON chat_message_attachments;
DROP POLICY IF EXISTS chat_messages_bot_scope ON chat_messages;
DROP POLICY IF EXISTS chat_sessions_bot_scope ON chat_sessions;
DROP FUNCTION IF EXISTS gw_bot_host();
DROP INDEX IF EXISTS chat_sessions_bot_host_idx;
ALTER TABLE chat_sessions DROP COLUMN IF EXISTS bot_host_id;
DO $$
BEGIN
    IF to_regclass('_sqlx_migrations') IS NOT NULL THEN
        DELETE FROM _sqlx_migrations WHERE version = 1007;
    END IF;
END $$;

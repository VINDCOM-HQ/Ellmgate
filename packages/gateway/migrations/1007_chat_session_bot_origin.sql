ALTER TABLE chat_sessions ADD COLUMN IF NOT EXISTS bot_host_id uuid;

CREATE INDEX IF NOT EXISTS chat_sessions_bot_host_idx
    ON chat_sessions (tenant_id, user_id, bot_host_id)
    WHERE bot_host_id IS NOT NULL;

CREATE OR REPLACE FUNCTION gw_bot_host() RETURNS uuid
    LANGUAGE sql STABLE
    AS $$ SELECT NULLIF(current_setting('app.bot_host_id', true), '')::uuid $$;

DROP POLICY IF EXISTS chat_sessions_bot_scope ON chat_sessions;
CREATE POLICY chat_sessions_bot_scope ON chat_sessions AS RESTRICTIVE FOR ALL
    USING      ((SELECT gw_bot_host()) IS NULL OR bot_host_id = (SELECT gw_bot_host()))
    WITH CHECK ((SELECT gw_bot_host()) IS NULL OR bot_host_id = (SELECT gw_bot_host()));

DROP POLICY IF EXISTS chat_messages_bot_scope ON chat_messages;
CREATE POLICY chat_messages_bot_scope ON chat_messages AS RESTRICTIVE FOR ALL
    USING ((SELECT gw_bot_host()) IS NULL
           OR EXISTS (SELECT 1 FROM chat_sessions s WHERE s.id = chat_messages.session_id))
    WITH CHECK ((SELECT gw_bot_host()) IS NULL
           OR EXISTS (SELECT 1 FROM chat_sessions s WHERE s.id = chat_messages.session_id));

DROP POLICY IF EXISTS chat_message_attachments_bot_scope ON chat_message_attachments;
CREATE POLICY chat_message_attachments_bot_scope ON chat_message_attachments AS RESTRICTIVE FOR ALL
    USING ((SELECT gw_bot_host()) IS NULL
           OR EXISTS (SELECT 1 FROM chat_messages m WHERE m.id = chat_message_attachments.message_id))
    WITH CHECK ((SELECT gw_bot_host()) IS NULL
           OR EXISTS (SELECT 1 FROM chat_messages m WHERE m.id = chat_message_attachments.message_id));

DROP POLICY IF EXISTS chat_message_tool_events_bot_scope ON chat_message_tool_events;
CREATE POLICY chat_message_tool_events_bot_scope ON chat_message_tool_events AS RESTRICTIVE FOR ALL
    USING ((SELECT gw_bot_host()) IS NULL
           OR EXISTS (SELECT 1 FROM chat_sessions s WHERE s.id = chat_message_tool_events.session_id))
    WITH CHECK ((SELECT gw_bot_host()) IS NULL
           OR EXISTS (SELECT 1 FROM chat_sessions s WHERE s.id = chat_message_tool_events.session_id));

DROP POLICY IF EXISTS chat_shares_bot_scope ON chat_shares;
CREATE POLICY chat_shares_bot_scope ON chat_shares AS RESTRICTIVE FOR ALL
    USING ((SELECT gw_bot_host()) IS NULL)
    WITH CHECK ((SELECT gw_bot_host()) IS NULL);

DROP POLICY IF EXISTS chat_folders_bot_scope ON chat_folders;
CREATE POLICY chat_folders_bot_scope ON chat_folders AS RESTRICTIVE FOR ALL
    USING ((SELECT gw_bot_host()) IS NULL)
    WITH CHECK ((SELECT gw_bot_host()) IS NULL);

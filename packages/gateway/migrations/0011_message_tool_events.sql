CREATE TABLE chat_message_tool_events (
    id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    session_id          uuid NOT NULL REFERENCES chat_sessions(id) ON DELETE CASCADE,
    user_message_id     uuid NOT NULL REFERENCES chat_messages(id) ON DELETE CASCADE,
    tenant_id           uuid NOT NULL,
    user_id             uuid NOT NULL,
    tool_call_id        text NOT NULL,
    tool_name           text NOT NULL,
    subagent_type       text,
    description_ct      bytea,
    description_nonce   bytea CHECK (
        description_ct IS NULL AND description_nonce IS NULL
        OR description_ct IS NOT NULL AND description_nonce IS NOT NULL
            AND octet_length(description_nonce) = 12
    ),
    prompt_ct           bytea,
    prompt_nonce        bytea CHECK (
        prompt_ct IS NULL AND prompt_nonce IS NULL
        OR prompt_ct IS NOT NULL AND prompt_nonce IS NOT NULL
            AND octet_length(prompt_nonce) = 12
    ),
    content_ct          bytea NOT NULL,
    content_nonce       bytea NOT NULL CHECK (octet_length(content_nonce) = 12),
    status              text NOT NULL CHECK (status IN ('done', 'error')),
    created_at          timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX chat_message_tool_events_session_idx
    ON chat_message_tool_events (tenant_id, session_id, created_at);

CREATE INDEX chat_message_tool_events_user_message_idx
    ON chat_message_tool_events (tenant_id, user_message_id, created_at);

ALTER TABLE chat_message_tool_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE chat_message_tool_events FORCE ROW LEVEL SECURITY;

CREATE POLICY chat_message_tool_events_select ON chat_message_tool_events FOR SELECT
    USING (tenant_id = (SELECT gw_tenant()) AND user_id = (SELECT gw_user()));
CREATE POLICY chat_message_tool_events_insert ON chat_message_tool_events FOR INSERT
    WITH CHECK (tenant_id = (SELECT gw_tenant()) AND user_id = (SELECT gw_user()));
CREATE POLICY chat_message_tool_events_delete ON chat_message_tool_events FOR DELETE
    USING (tenant_id = (SELECT gw_tenant()) AND user_id = (SELECT gw_user()));

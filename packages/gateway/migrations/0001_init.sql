-- Ellmgate Gateway initial schema
-- Database: ellmgate_gateway (separate from admin_console, same Postgres cluster)
-- All user content encrypted at rest with per-user derived key (AES-256-GCM)
-- Row-level security enforced with FORCE

CREATE EXTENSION IF NOT EXISTS pgcrypto;

-- -----------------------------------------------------------------------------
-- Session-variable helpers for RLS (fail closed when unset)
-- -----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION gw_tenant() RETURNS uuid
    LANGUAGE sql STABLE
    AS $$ SELECT current_setting('app.tenant_id', false)::uuid $$;

CREATE OR REPLACE FUNCTION gw_user() RETURNS uuid
    LANGUAGE sql STABLE
    AS $$ SELECT current_setting('app.user_id', false)::uuid $$;

-- -----------------------------------------------------------------------------
-- chat_sessions
-- -----------------------------------------------------------------------------
CREATE TABLE chat_sessions (
    id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id       uuid NOT NULL,
    user_id         uuid NOT NULL,
    title_ct        bytea NOT NULL,
    title_nonce     bytea NOT NULL CHECK (octet_length(title_nonce) = 12),
    persona_id      uuid,
    model_id        text,
    provider_id     text,
    created_at      timestamptz NOT NULL DEFAULT now(),
    updated_at      timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX chat_sessions_user_updated_idx
    ON chat_sessions (tenant_id, user_id, updated_at DESC);

ALTER TABLE chat_sessions ENABLE ROW LEVEL SECURITY;
ALTER TABLE chat_sessions FORCE  ROW LEVEL SECURITY;

CREATE POLICY chat_sessions_select ON chat_sessions FOR SELECT
    USING (tenant_id = (SELECT gw_tenant()) AND user_id = (SELECT gw_user()));
CREATE POLICY chat_sessions_insert ON chat_sessions FOR INSERT
    WITH CHECK (tenant_id = (SELECT gw_tenant()) AND user_id = (SELECT gw_user()));
CREATE POLICY chat_sessions_update ON chat_sessions FOR UPDATE
    USING      (tenant_id = (SELECT gw_tenant()) AND user_id = (SELECT gw_user()))
    WITH CHECK (tenant_id = (SELECT gw_tenant()) AND user_id = (SELECT gw_user()));
CREATE POLICY chat_sessions_delete ON chat_sessions FOR DELETE
    USING (tenant_id = (SELECT gw_tenant()) AND user_id = (SELECT gw_user()));

-- -----------------------------------------------------------------------------
-- chat_messages
-- -----------------------------------------------------------------------------
CREATE TABLE chat_messages (
    id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    session_id          uuid NOT NULL REFERENCES chat_sessions(id) ON DELETE CASCADE,
    tenant_id           uuid NOT NULL,
    user_id             uuid NOT NULL,
    role                text NOT NULL CHECK (role IN ('user', 'assistant', 'system')),
    parent_id           uuid REFERENCES chat_messages(id) ON DELETE SET NULL,
    content_ct          bytea NOT NULL,
    content_nonce       bytea NOT NULL CHECK (octet_length(content_nonce) = 12),
    tokens_prompt       integer NOT NULL DEFAULT 0 CHECK (tokens_prompt >= 0),
    tokens_completion   integer NOT NULL DEFAULT 0 CHECK (tokens_completion >= 0),
    model_id            text,
    provider_id         text,
    finish_reason       text,
    created_at          timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX chat_messages_session_idx
    ON chat_messages (tenant_id, session_id, created_at);

CREATE INDEX chat_messages_user_idx
    ON chat_messages (tenant_id, user_id, created_at DESC);

ALTER TABLE chat_messages ENABLE ROW LEVEL SECURITY;
ALTER TABLE chat_messages FORCE  ROW LEVEL SECURITY;

CREATE POLICY chat_messages_select ON chat_messages FOR SELECT
    USING (tenant_id = (SELECT gw_tenant()) AND user_id = (SELECT gw_user()));
CREATE POLICY chat_messages_insert ON chat_messages FOR INSERT
    WITH CHECK (tenant_id = (SELECT gw_tenant()) AND user_id = (SELECT gw_user()));
CREATE POLICY chat_messages_update ON chat_messages FOR UPDATE
    USING      (tenant_id = (SELECT gw_tenant()) AND user_id = (SELECT gw_user()))
    WITH CHECK (tenant_id = (SELECT gw_tenant()) AND user_id = (SELECT gw_user()));
CREATE POLICY chat_messages_delete ON chat_messages FOR DELETE
    USING (tenant_id = (SELECT gw_tenant()) AND user_id = (SELECT gw_user()));

-- -----------------------------------------------------------------------------
-- updated_at trigger for sessions
-- -----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION chat_sessions_touch_updated_at() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
BEGIN
    NEW.updated_at = now();
    RETURN NEW;
END;
$$;

CREATE TRIGGER chat_sessions_updated_at
    BEFORE UPDATE ON chat_sessions
    FOR EACH ROW EXECUTE FUNCTION chat_sessions_touch_updated_at();

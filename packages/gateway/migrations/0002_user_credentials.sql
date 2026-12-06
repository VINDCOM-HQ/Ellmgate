-- Per-user OAuth / device-code credentials.
--
-- The gateway owns these credentials end-to-end: it exchanges the device code
-- with the upstream provider, encrypts the token with the user's derived key
-- (AES-256-GCM, same key hierarchy as chat content), and stores it here.
-- The admin console never sees the raw token.
--
-- Tokens are encrypted at rest:
--   token_ct    = AES-256-GCM(user_key, token, aad="ibgw/credential/token/v1")
--   token_nonce = 12-byte random IV
--
-- RLS enforced: each user can only read their own credentials.

CREATE TABLE user_credentials (
    id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id       uuid NOT NULL,
    user_id         uuid NOT NULL,
    provider_id     text NOT NULL,
    auth_type       text NOT NULL CHECK (auth_type IN ('oauth', 'device-code')),
    token_ct        bytea NOT NULL,
    token_nonce     bytea NOT NULL CHECK (octet_length(token_nonce) = 12),
    scope           text,
    expires_at      timestamptz NOT NULL,
    created_at      timestamptz NOT NULL DEFAULT now(),
    updated_at      timestamptz NOT NULL DEFAULT now(),

    CONSTRAINT user_credentials_unique UNIQUE (tenant_id, user_id, provider_id)
);

CREATE INDEX user_credentials_lookup_idx
    ON user_credentials (tenant_id, user_id, provider_id);

ALTER TABLE user_credentials ENABLE ROW LEVEL SECURITY;
ALTER TABLE user_credentials FORCE  ROW LEVEL SECURITY;

CREATE POLICY user_credentials_select ON user_credentials FOR SELECT
    USING (tenant_id = (SELECT gw_tenant()) AND user_id = (SELECT gw_user()));
CREATE POLICY user_credentials_insert ON user_credentials FOR INSERT
    WITH CHECK (tenant_id = (SELECT gw_tenant()) AND user_id = (SELECT gw_user()));
CREATE POLICY user_credentials_update ON user_credentials FOR UPDATE
    USING      (tenant_id = (SELECT gw_tenant()) AND user_id = (SELECT gw_user()))
    WITH CHECK (tenant_id = (SELECT gw_tenant()) AND user_id = (SELECT gw_user()));
CREATE POLICY user_credentials_delete ON user_credentials FOR DELETE
    USING (tenant_id = (SELECT gw_tenant()) AND user_id = (SELECT gw_user()));

CREATE TRIGGER user_credentials_updated_at
    BEFORE UPDATE ON user_credentials
    FOR EACH ROW EXECUTE FUNCTION chat_sessions_touch_updated_at();

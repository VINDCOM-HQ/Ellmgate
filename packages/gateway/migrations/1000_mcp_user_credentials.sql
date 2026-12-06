CREATE TABLE IF NOT EXISTS mcp_user_credentials (
    id                        uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id                 uuid NOT NULL,
    user_id                   uuid NOT NULL,
    mcp_server_id             text NOT NULL,
    purpose                   text NOT NULL,
    audience                  text NOT NULL,
    issuer                    text,
    audience_binding          text NOT NULL,
    token_type                text NOT NULL,
    scope                     text,
    access_token_ct           bytea,
    access_token_nonce        bytea,
    access_token_expires_at   timestamptz,
    refresh_token_ct          bytea,
    refresh_token_nonce       bytea,
    refresh_token_expires_at  timestamptz,
    rotation_generation       bigint NOT NULL DEFAULT 0,
    revoked_at                timestamptz,
    created_at                timestamptz NOT NULL DEFAULT now(),
    updated_at                timestamptz NOT NULL DEFAULT now(),

    CONSTRAINT mcp_user_credentials_unique
        UNIQUE (tenant_id, user_id, mcp_server_id, purpose),
    CONSTRAINT mcp_user_credentials_server_id_shape
        CHECK (mcp_server_id <> '' AND octet_length(mcp_server_id) <= 256),
    CONSTRAINT mcp_user_credentials_purpose_shape
        CHECK (purpose <> '' AND octet_length(purpose) <= 256),
    CONSTRAINT mcp_user_credentials_audience_shape
        CHECK (audience <> '' AND octet_length(audience) <= 1024),
    CONSTRAINT mcp_user_credentials_issuer_shape
        CHECK (issuer IS NULL OR (issuer <> '' AND octet_length(issuer) <= 1024)),
    CONSTRAINT mcp_user_credentials_audience_binding_shape
        CHECK (audience_binding IN ('provider_asserted', 'gateway_only')),
    CONSTRAINT mcp_user_credentials_token_type_shape
        CHECK (token_type IN ('bearer')),
    CONSTRAINT mcp_user_credentials_generation_non_negative
        CHECK (rotation_generation >= 0),
    CONSTRAINT mcp_user_credentials_access_pair
        CHECK ((access_token_ct IS NULL) = (access_token_nonce IS NULL)),
    CONSTRAINT mcp_user_credentials_refresh_pair
        CHECK ((refresh_token_ct IS NULL) = (refresh_token_nonce IS NULL)),
    CONSTRAINT mcp_user_credentials_access_nonce_length
        CHECK (access_token_nonce IS NULL OR octet_length(access_token_nonce) = 12),
    CONSTRAINT mcp_user_credentials_refresh_nonce_length
        CHECK (refresh_token_nonce IS NULL OR octet_length(refresh_token_nonce) = 12),
    CONSTRAINT mcp_user_credentials_live_row_holds_material
        CHECK (revoked_at IS NOT NULL OR access_token_ct IS NOT NULL),
    CONSTRAINT mcp_user_credentials_revoked_row_holds_nothing
        CHECK (revoked_at IS NULL OR (access_token_ct IS NULL AND refresh_token_ct IS NULL))
);

CREATE INDEX IF NOT EXISTS mcp_user_credentials_principal_idx
    ON mcp_user_credentials (tenant_id, user_id)
    WHERE revoked_at IS NULL;

ALTER TABLE mcp_user_credentials ENABLE ROW LEVEL SECURITY;
ALTER TABLE mcp_user_credentials FORCE  ROW LEVEL SECURITY;

DROP POLICY IF EXISTS mcp_user_credentials_select ON mcp_user_credentials;
CREATE POLICY mcp_user_credentials_select ON mcp_user_credentials FOR SELECT
    USING (tenant_id = (SELECT gw_tenant()) AND user_id = (SELECT gw_user()));
DROP POLICY IF EXISTS mcp_user_credentials_insert ON mcp_user_credentials;
CREATE POLICY mcp_user_credentials_insert ON mcp_user_credentials FOR INSERT
    WITH CHECK (tenant_id = (SELECT gw_tenant()) AND user_id = (SELECT gw_user()));
DROP POLICY IF EXISTS mcp_user_credentials_update ON mcp_user_credentials;
CREATE POLICY mcp_user_credentials_update ON mcp_user_credentials FOR UPDATE
    USING      (tenant_id = (SELECT gw_tenant()) AND user_id = (SELECT gw_user()))
    WITH CHECK (tenant_id = (SELECT gw_tenant()) AND user_id = (SELECT gw_user()));
DROP POLICY IF EXISTS mcp_user_credentials_delete ON mcp_user_credentials;
CREATE POLICY mcp_user_credentials_delete ON mcp_user_credentials FOR DELETE
    USING (tenant_id = (SELECT gw_tenant()) AND user_id = (SELECT gw_user()));

DROP TRIGGER IF EXISTS mcp_user_credentials_updated_at ON mcp_user_credentials;
CREATE TRIGGER mcp_user_credentials_updated_at
    BEFORE UPDATE ON mcp_user_credentials
    FOR EACH ROW EXECUTE FUNCTION chat_sessions_touch_updated_at();

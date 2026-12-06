-- Shared MCP OAuth authorization transactions.
--
-- The broker's state machine (src/routes/mcp_oauth/transaction.rs) was held in
-- process memory, which is correct for exactly one gateway replica. Behind two
-- or more, the provider's callback can land on a different pod than the one
-- that minted the transaction and the flow fails intermittently. This table is
-- the shared substitution the `TransactionStore` trait exists for.
--
-- WHY THIS TABLE IS NOT SCOPED TO gw_tenant() / gw_user()
--
-- Every other gateway table is addressed by the acting principal, so its
-- policies key on gw_tenant()/gw_user(). Two of this table's three read paths
-- have no acting principal by construction:
--
--   * GET /mcp/oauth/launch/{id}?lt=...  is a browser leg. It authenticates
--     with a one-time launch token, not a gateway bearer, because the browser
--     may be on another device entirely. That is the whole reason the callback
--     lives on the gateway rather than the admin console.
--   * GET /mcp/oauth/callback            resolves the broker session first, but
--     it must still read the transaction under the state alone: when the
--     session principal does NOT match the transaction's initiator the
--     transaction has to be BURNT (R1). A principal-scoped read would return
--     zero rows and silently leave a leaked state completable by its initiator.
--
-- The row's principal is therefore the thing being discovered, not an input. A
-- gw_user() policy could not express these reads at all. The addressing key is
-- an unguessable 256-bit capability digest instead, and the identity check runs
-- afterwards in complete_callback against the broker session.
--
-- So the policies key on a broker-scope setting the store sets on its own short
-- transactions. The property that buys: any query issued through an ordinary
-- ScopedDb transaction (which sets only app.tenant_id / app.user_id) reads zero
-- rows of this table. RLS is still ENABLEd and FORCEd, so the owner role is
-- subject to it too, and db.rs::assert_rls_forced keeps it that way.

CREATE OR REPLACE FUNCTION gw_mcp_oauth_broker() RETURNS boolean
    LANGUAGE sql STABLE
    AS $$ SELECT coalesce(current_setting('app.mcp_oauth_broker', true), '') = 'on' $$;

-- Secret material at rest: `state`, the PKCE `code_verifier` and the OAuth
-- client secret are sealed with AES-256-GCM under the same per-user key
-- hierarchy as chat content and the credential vault
-- (crypto::seal, HKDF(HKDF(root_KEK, tenant), user)). The launch token and the
-- state are additionally indexed by SHA-256 digest and never stored in clear:
-- the digest columns are what the single-use transitions match on.
CREATE TABLE IF NOT EXISTS mcp_oauth_transactions (
    id                          uuid PRIMARY KEY,
    tenant_id                   uuid NOT NULL,
    user_id                     uuid NOT NULL,
    status                      text NOT NULL,
    server_name                 text NOT NULL,
    mcp_server_id               text,
    resource                    text NOT NULL,
    issuer                      text NOT NULL,
    client_id                   text NOT NULL,
    token_endpoint_auth_method  text NOT NULL,
    authorization_endpoint      text NOT NULL,
    token_endpoint              text NOT NULL,
    redirect_uri                text NOT NULL,
    scopes                      text[] NOT NULL DEFAULT '{}',
    issuer_parameter_supported  boolean NOT NULL,
    launch_token_digest         bytea NOT NULL,
    state_digest                bytea,
    state_ct                    bytea,
    state_nonce                 bytea,
    code_verifier_ct            bytea,
    code_verifier_nonce         bytea,
    client_secret_ct            bytea,
    client_secret_nonce         bytea,
    created_at                  timestamptz NOT NULL DEFAULT now(),
    updated_at                  timestamptz NOT NULL DEFAULT now(),
    expires_at                  timestamptz NOT NULL,

    CONSTRAINT mcp_oauth_transactions_status_shape
        CHECK (status IN ('initiated', 'launched', 'completed', 'failed')),
    CONSTRAINT mcp_oauth_transactions_launch_digest_length
        CHECK (octet_length(launch_token_digest) = 32),
    CONSTRAINT mcp_oauth_transactions_state_digest_length
        CHECK (state_digest IS NULL OR octet_length(state_digest) = 32),
    CONSTRAINT mcp_oauth_transactions_state_pair
        CHECK ((state_ct IS NULL) = (state_nonce IS NULL)),
    CONSTRAINT mcp_oauth_transactions_verifier_pair
        CHECK ((code_verifier_ct IS NULL) = (code_verifier_nonce IS NULL)),
    CONSTRAINT mcp_oauth_transactions_secret_pair
        CHECK ((client_secret_ct IS NULL) = (client_secret_nonce IS NULL)),
    CONSTRAINT mcp_oauth_transactions_state_nonce_length
        CHECK (state_nonce IS NULL OR octet_length(state_nonce) = 12),
    CONSTRAINT mcp_oauth_transactions_verifier_nonce_length
        CHECK (code_verifier_nonce IS NULL OR octet_length(code_verifier_nonce) = 12),
    CONSTRAINT mcp_oauth_transactions_secret_nonce_length
        CHECK (client_secret_nonce IS NULL OR octet_length(client_secret_nonce) = 12),
    -- A transaction that can still be launched or completed must still hold the
    -- material those legs need. Mirrors mcp_user_credentials_live_row_holds_material.
    CONSTRAINT mcp_oauth_transactions_live_row_holds_material
        CHECK (status IN ('completed', 'failed')
               OR (state_ct IS NOT NULL AND code_verifier_ct IS NOT NULL)),
    -- A terminal transaction keeps its row for the status endpoint and keeps
    -- nothing else: no replayable state index entry, no verifier, no secret.
    CONSTRAINT mcp_oauth_transactions_terminal_row_holds_nothing
        CHECK (status NOT IN ('completed', 'failed')
               OR (state_digest IS NULL
                   AND state_ct IS NULL
                   AND code_verifier_ct IS NULL
                   AND client_secret_ct IS NULL)),
    CONSTRAINT mcp_oauth_transactions_server_name_shape
        CHECK (server_name <> '' AND octet_length(server_name) <= 200),
    -- Every value below is bound into the AEAD associated data of the three
    -- sealed slots, and the shared encoder caps a context value at 1024 bytes.
    -- Refusing an over-long value here keeps the two limits from disagreeing.
    CONSTRAINT mcp_oauth_transactions_bound_field_lengths
        CHECK (octet_length(resource) <= 1024
               AND octet_length(issuer) <= 1024
               AND octet_length(client_id) <= 1024
               AND octet_length(redirect_uri) <= 1024
               AND octet_length(authorization_endpoint) <= 1024
               AND octet_length(token_endpoint) <= 1024
               AND octet_length(token_endpoint_auth_method) <= 128
               AND octet_length(array_to_string(scopes, ' ')) <= 1024
               AND (mcp_server_id IS NULL OR octet_length(mcp_server_id) <= 256))
);

-- The state index. UNIQUE so two live transactions can never share a state;
-- NULLable because consuming the state IS nulling this column, which is what
-- makes Launched -> Completed | Failed single use.
CREATE UNIQUE INDEX IF NOT EXISTS mcp_oauth_transactions_state_digest_idx
    ON mcp_oauth_transactions (state_digest);

-- Reclamation: the insert path deletes every row past its TTL in the same
-- statement that admits a new one, so expired transactions do not accumulate.
CREATE INDEX IF NOT EXISTS mcp_oauth_transactions_expiry_idx
    ON mcp_oauth_transactions (expires_at);

-- The status endpoint is object-level authorised on (id, tenant, user).
CREATE INDEX IF NOT EXISTS mcp_oauth_transactions_principal_idx
    ON mcp_oauth_transactions (tenant_id, user_id);

ALTER TABLE mcp_oauth_transactions ENABLE ROW LEVEL SECURITY;
ALTER TABLE mcp_oauth_transactions FORCE  ROW LEVEL SECURITY;

DROP POLICY IF EXISTS mcp_oauth_transactions_select ON mcp_oauth_transactions;
CREATE POLICY mcp_oauth_transactions_select ON mcp_oauth_transactions FOR SELECT
    USING ((SELECT gw_mcp_oauth_broker()));
DROP POLICY IF EXISTS mcp_oauth_transactions_insert ON mcp_oauth_transactions;
CREATE POLICY mcp_oauth_transactions_insert ON mcp_oauth_transactions FOR INSERT
    WITH CHECK ((SELECT gw_mcp_oauth_broker()));
DROP POLICY IF EXISTS mcp_oauth_transactions_update ON mcp_oauth_transactions;
CREATE POLICY mcp_oauth_transactions_update ON mcp_oauth_transactions FOR UPDATE
    USING      ((SELECT gw_mcp_oauth_broker()))
    WITH CHECK ((SELECT gw_mcp_oauth_broker()));
DROP POLICY IF EXISTS mcp_oauth_transactions_delete ON mcp_oauth_transactions;
CREATE POLICY mcp_oauth_transactions_delete ON mcp_oauth_transactions FOR DELETE
    USING ((SELECT gw_mcp_oauth_broker()));

DROP TRIGGER IF EXISTS mcp_oauth_transactions_updated_at ON mcp_oauth_transactions;
CREATE TRIGGER mcp_oauth_transactions_updated_at
    BEFORE UPDATE ON mcp_oauth_transactions
    FOR EACH ROW EXECUTE FUNCTION chat_sessions_touch_updated_at();

-- Sender-constrained (DPoP, RFC 9449) device binding.
--
-- Each native client holds a non-extractable EC P-256 key in its device
-- keystore and proves possession on every request by signing a DPoP proof JWT.
-- We record the RFC 7638 SHA-256 thumbprint (`jkt`) of that public key per
-- (tenant, user) on first use (trust-on-first-use). Subsequent requests whose
-- proof carries a different `jkt` are rejected as a device mismatch — a stolen
-- bearer token alone is then useless without the corresponding private key.
--
-- Multiple rows per (tenant, user) are allowed: a user may legitimately sign in
-- from several devices, each registered on its own first use. The composite
-- primary key (tenant_id, user_id, jkt) makes registration idempotent.
--
-- Security model (matches the other gateway tables):
--   * FORCE row-level security confines every row to its owning (tenant, user)
--     even for the table-owning gateway role (which would otherwise bypass RLS).
--   * `jkt` is a public-key thumbprint — not a secret, not PII — so it is stored
--     in clear; it is only meaningful when combined with the matching proof.

CREATE TABLE user_device_keys (
    tenant_id   uuid        NOT NULL,
    user_id     uuid        NOT NULL,
    jkt         text        NOT NULL,
    created_at  timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (tenant_id, user_id, jkt)
);

ALTER TABLE user_device_keys ENABLE ROW LEVEL SECURITY;
ALTER TABLE user_device_keys FORCE  ROW LEVEL SECURITY;

CREATE POLICY user_device_keys_select ON user_device_keys FOR SELECT
    USING (tenant_id = (SELECT gw_tenant()) AND user_id = (SELECT gw_user()));
CREATE POLICY user_device_keys_insert ON user_device_keys FOR INSERT
    WITH CHECK (tenant_id = (SELECT gw_tenant()) AND user_id = (SELECT gw_user()));
CREATE POLICY user_device_keys_delete ON user_device_keys FOR DELETE
    USING (tenant_id = (SELECT gw_tenant()) AND user_id = (SELECT gw_user()));
-- No UPDATE policy: a thumbprint is immutable (register / revoke only).

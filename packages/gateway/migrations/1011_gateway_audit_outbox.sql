CREATE TABLE IF NOT EXISTS gateway_audit_outbox (
    id uuid PRIMARY KEY,
    tenant_id uuid NOT NULL,
    user_id uuid NOT NULL,
    kind text NOT NULL CHECK (kind IN ('chat_outcome', 'tool_approval', 'session_delete', 'session_retention')),
    event_key text NOT NULL CHECK (length(event_key) BETWEEN 1 AND 200),
    payload_ct bytea NOT NULL CHECK (octet_length(payload_ct) <= 1048592),
    payload_nonce bytea NOT NULL CHECK (octet_length(payload_nonce) = 12),
    attempts integer NOT NULL DEFAULT 0 CHECK (attempts >= 0),
    created_at timestamptz NOT NULL DEFAULT now(),
    next_attempt_at timestamptz NOT NULL DEFAULT now(),
    UNIQUE (tenant_id, kind, event_key)
);

CREATE INDEX IF NOT EXISTS gateway_audit_outbox_delivery_idx
    ON gateway_audit_outbox (tenant_id, next_attempt_at, created_at);

ALTER TABLE gateway_audit_outbox ENABLE ROW LEVEL SECURITY;
ALTER TABLE gateway_audit_outbox FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS gateway_audit_outbox_scope ON gateway_audit_outbox;
CREATE POLICY gateway_audit_outbox_scope ON gateway_audit_outbox
    USING (
        tenant_id = (SELECT tenant_id FROM gateway_deployment_binding WHERE singleton)
        AND tenant_id = gw_tenant()
        AND coalesce(current_setting('app.audit_outbox_worker', true), '') = 'on'
    )
    WITH CHECK (
        tenant_id = (SELECT tenant_id FROM gateway_deployment_binding WHERE singleton)
        AND tenant_id = gw_tenant()
        AND coalesce(current_setting('app.audit_outbox_worker', true), '') = 'on'
    );
